import { groupBy, uniq } from 'lodash-es';
import {
	trackPending,
	type TrackedOutcome,
	type TrackingDependencies
} from '$lib/chain/sendAndConfirm';

/** A claim that was submitted and whose confirmation was not seen. */
export type PendingClaim = {
	/** The transactionId of every approval this transaction claims. */
	approvalIds: string[];
	txId: string;
	lastValid: number;
	/** One token name for each approval, where the notice covers more than one token. */
	tokens?: string[];
	/** The transaction can no longer land. */
	expired?: boolean;
};

export const isUnsettled = (claim: PendingClaim) => !claim.expired;

/** Drops the claims that a new submission for any of the same approvals takes the place of. */
export function withoutApprovals<T extends PendingClaim>(claims: T[], approvalIds: string[]): T[] {
	return claims.filter((claim) => !claim.approvalIds.some((id) => approvalIds.includes(id)));
}

/** A confirmed claim goes, an expired one stays and says so, and anything else changes nothing. */
export function settleClaim<T extends PendingClaim>(
	claims: T[],
	txId: string,
	status: TrackedOutcome['status']
): T[] {
	if (status === 'confirmed') return claims.filter((claim) => claim.txId !== txId);
	if (status !== 'expired') return claims;
	return claims.map((claim) => (claim.txId === txId ? { ...claim, expired: true } : claim));
}

/** The paragraphs of the notice. A txId adds the link to that transaction. */
export function noticeLines(claims: PendingClaim[]): Array<{ text: string; txId?: string }> {
	const unsettled = claims.filter(isUnsettled);
	const count = unsettled.reduce((sum, { tokens }) => sum + (tokens?.length ?? 1), 0);
	const names = ({ tokens }: PendingClaim) => (tokens ? `${uniq(tokens).join(', ')}: ` : '');
	const sent =
		count === 1
			? 'Your claim was sent but is not confirmed yet.'
			: `${count} claims were sent but are not confirmed yet.`;
	const check = unsettled.length === 1 ? 'Check the transaction' : 'Check the transactions';
	return [
		...(count > 0 ? [{ text: `${sent} ${check} before you claim again.` }] : []),
		...unsettled.map((claim) => ({ text: names(claim), txId: claim.txId })),
		...claims
			.filter((claim) => claim.expired)
			.map((claim) => ({
				text: `${names(claim)}Your claim did not go through. You can claim again.`,
				txId: claim.txId
			}))
	];
}

/** What became of one approval in a Claim All run. A claim that is still pending has no result. */
export type BulkClaimResult = {
	success: boolean;
	tokenName: string;
	wallet: string;
	/** The transactionId of the approval. */
	approvalId: string;
	error?: string;
	txId?: string;
};

/** The notice of the claims that failed: a heading, and one line for each different reason. */
export function failedClaimLines(
	results: BulkClaimResult[],
	wallet: string | undefined,
	claimableIds: string[]
): string[] {
	const failed = results.filter(
		(result) =>
			!result.success && result.wallet === wallet && claimableIds.includes(result.approvalId)
	);
	if (failed.length === 0) return [];
	return [
		`${failed.length} ${failed.length === 1 ? 'claim' : 'claims'} did not go through.`,
		...Object.entries(groupBy(failed, 'error')).map(
			([reason, group]) => `${uniq(group.map(({ tokenName }) => tokenName)).join(', ')}: ${reason}`
		)
	];
}

/** Follows the unsettled claims it was last given, and reports each one that settles. */
export function createClaimTracker(
	deps: TrackingDependencies,
	onSettled: (txId: string, status: 'confirmed' | 'expired') => void
) {
	const trackers = new Map<string, AbortController>();

	async function track({ txId, lastValid }: PendingClaim) {
		const controller = new AbortController();
		trackers.set(txId, controller);
		const { status } = await trackPending(
			{ status: 'pending', txIds: [txId], firstTxId: txId, lastValid },
			deps,
			{ signal: controller.signal }
		);
		if (controller.signal.aborted) return;
		if (status === 'confirmed' || status === 'expired') onSettled(txId, status);
	}

	function sync(claims: PendingClaim[]) {
		const unsettled = claims.filter(isUnsettled);
		for (const [txId, controller] of trackers) {
			if (unsettled.some((claim) => claim.txId === txId)) continue;
			controller.abort();
			trackers.delete(txId);
		}
		for (const claim of unsettled) {
			if (!trackers.has(claim.txId)) void track(claim);
		}
	}

	return { sync, stop: () => sync([]) };
}
