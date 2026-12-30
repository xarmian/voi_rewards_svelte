import type { Transaction } from 'algosdk';
import {
	retryable,
	sendAndConfirm,
	type Outcome,
	type PendingOutcome,
	type SendDependencies,
	type TrackedOutcome
} from './sendAndConfirm';

export function sendGroups(
	signedGroups: Uint8Array[][],
	deps: SendDependencies & {
		beforeSend?: (pending: PendingOutcome, index: number) => void;
		onOutcome?: (outcome: Outcome, index: number) => void;
	}
): Promise<Outcome[]> {
	return Promise.all(
		signedGroups.map(async (group, index) => {
			const outcome = await sendAndConfirm(group, deps, {
				beforeSend: deps.beforeSend && ((pending) => deps.beforeSend!(pending, index))
			});
			// Publish each outcome immediately, without waiting for the other groups.
			deps.onOutcome?.(outcome, index);
			return outcome;
		})
	);
}

/** Whether a transaction ID occurs more than once: the ledger pays each ID only once. Equal rows in
 * groups that differ elsewhere have different IDs, because the group is part of the ID. */
export function repeatsTransaction(groups: readonly (readonly Transaction[])[]): boolean {
	const ids = groups.flat().map((txn) => txn.txID());
	return new Set(ids).size !== ids.length;
}

export function retryRecipients<T>(
	outcomes: readonly (TrackedOutcome | undefined)[],
	recipientsByGroup: readonly (readonly T[])[]
): T[] {
	return retryable(outcomes).flatMap((index) => recipientsByGroup[index] ?? []);
}
