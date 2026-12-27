import algosdk from 'algosdk';
import { httpStatus } from './algodShapes';
import { indexerCaughtUpPast } from './indexerHealth';

export type PendingOutcome = {
	status: 'pending';
	txIds: string[];
	firstTxId: string;
	lastValid: number;
};

export type Outcome =
	| { status: 'confirmed'; txIds: string[]; confirmedRound: number }
	| PendingOutcome
	| { status: 'rejected'; txIds: string[]; error: string };

export type TrackedOutcome = Outcome | { status: 'expired'; txIds: string[] };

export type SendDependencies = {
	send(group: Uint8Array[]): Promise<unknown>;
	waitForConfirmation(txId: string): Promise<{ 'confirmed-round'?: number }>;
};

export type TrackingDependencies = {
	// Positive evidence only: any node reporting a confirmed round is proof it landed.
	pendingInfo(txId: string): Promise<{ 'confirmed-round'?: number }>;
	// Expiry requires fresh algod and exact-block evidence before searching for absence.
	algodRound(): Promise<number>;
	indexerHasBlock(round: number): Promise<boolean>;
	indexerSearch(txId: string): Promise<{
		'current-round': number;
		transactions: { id?: string; 'confirmed-round'?: number }[];
	}>;
};

export function groupInfo(signedGroup: Uint8Array[]) {
	if (signedGroup.length === 0) throw new Error('Cannot send an empty transaction group');
	const transactions = signedGroup.map((stxn) => algosdk.decodeSignedTransaction(stxn).txn);
	const txIds = transactions.map((txn) => txn.txID());
	return {
		txIds,
		firstTxId: txIds[0],
		lastValid: Math.min(...transactions.map((txn) => Number(txn.lastValid)))
	};
}

function submitRejectionMessage(error: unknown): string | undefined {
	if (httpStatus(error) !== 400) return undefined;

	// error.response.body is the raw body bytes and is NOT evidence: a proxy can answer 400 with
	// JSON that has no `message` key. algosdk copies the algod text into error.message only when
	// the body had one.
	if (typeof error !== 'object' || error === null || !('message' in error)) return undefined;
	const { message } = error;
	if (typeof message !== 'string') return undefined;

	// Only a refusal by the node's transaction pool proves the node doesn't hold the group. The node
	// pools a group first and broadcasts it after, and answers 400 with a message for a failed
	// broadcast too ("broadcast queue full"), when the pooled group can still land. A proxy can also
	// answer 400 with a message of its own.
	const poolRefusal = /\bTransactionPool\.Remember:/;
	// A full pool and a low fee are refused before the node looks the group up in the ledger, so a
	// group that was delivered twice can get either answer after it landed.
	const beforeLedgerCheck = /\bTransactionPool\.checkPendingQueueSize:|\bfee \d+ below threshold\b/;

	// Wording that says the TRANSACTION exists (ledger, pool, duplicate) keeps the send pending.
	// It must not match an asset, application or account that does not exist, or an ordinary
	// rejection would leave the send pending for a whole validity window for a transaction that
	// never landed.
	const alreadyExists =
		/already\s+in\s+(the\s+)?(transaction\s+)?(ledger|pool)|already\s+(been\s+)?(committed|confirmed|submitted|included|known|seen)|duplicate|\b(transaction|txn|txgroup)\b[^.]{0,40}\bexists?\b|\bexists?\s+in\s+(the\s+)?(transaction\s+)?(ledger|pool)\b/i;
	return poolRefusal.test(message) &&
		!beforeLedgerCheck.test(message) &&
		!alreadyExists.test(message)
		? message
		: undefined;
}

export async function sendAndConfirm(
	signedGroup: Uint8Array[],
	deps: SendDependencies,
	hooks: { beforeSend?(pending: PendingOutcome): void } = {}
): Promise<Outcome> {
	// Retain the signed txids even if the POST response or confirmation wait is lost.
	const pending: PendingOutcome = { status: 'pending', ...groupInfo(signedGroup) };
	// Persist first so a reload during submission or confirmation can resume the send.
	hooks.beforeSend?.(pending);
	try {
		await deps.send(signedGroup);
	} catch (error) {
		const message = submitRejectionMessage(error);
		return message ? { status: 'rejected', txIds: pending.txIds, error: message } : pending;
	}

	try {
		const confirmation = await deps.waitForConfirmation(pending.firstTxId);
		const confirmedRound = confirmation['confirmed-round'];
		if (confirmedRound !== undefined && confirmedRound > 0) {
			return { status: 'confirmed', txIds: pending.txIds, confirmedRound };
		}
	} catch {
		return pending;
	}
	return pending;
}

async function unknownOnError<T>(lookup: () => Promise<T>): Promise<T | undefined> {
	try {
		return await lookup();
	} catch {
		return undefined;
	}
}

function pause(intervalMs: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal?.aborted) return resolve();
		const timer = setTimeout(finish, intervalMs);
		signal?.addEventListener('abort', finish, { once: true });
		function finish() {
			clearTimeout(timer);
			signal?.removeEventListener('abort', finish);
			resolve();
		}
	});
}

export async function trackPending(
	outcome: PendingOutcome,
	deps: TrackingDependencies,
	{ intervalMs = 4000, signal }: { intervalMs?: number; signal?: AbortSignal } = {}
): Promise<TrackedOutcome> {
	if (signal?.aborted) return outcome;
	async function poll(): Promise<TrackedOutcome> {
		while (!signal?.aborted) {
			const caughtUp = indexerCaughtUpPast(outcome.lastValid, deps);
			if (signal?.aborted) break;
			const info = await unknownOnError(() => deps.pendingInfo(outcome.firstTxId));
			if (signal?.aborted) break;
			const confirmedRound = info?.['confirmed-round'];
			if (confirmedRound !== undefined && confirmedRound > 0) {
				return { status: 'confirmed', txIds: outcome.txIds, confirmedRound };
			}
			// A pool error from one node cannot prove the transaction was refused.
			// Keep tracking it until it confirms or expires.

			const probeResult = await caughtUp;
			if (signal?.aborted) break;

			// An error from the search proves nothing; keep polling.
			const search = await unknownOnError(() => deps.indexerSearch(outcome.firstTxId));
			if (signal?.aborted) break;
			if (search && Array.isArray(search.transactions)) {
				const found = search.transactions[0];
				if (found) {
					return {
						status: 'confirmed',
						txIds: outcome.txIds,
						confirmedRound: found['confirmed-round'] ?? 0
					};
				}
				// Absence is proof only after algod has passed lastValid and the indexer
				// returned that exact block before this search (TASK-117), AND this same search
				// response reports a current round at or past lastValid: the probe and the search are
				// two requests to one load-balanced URL, so a lagging backend can answer the search
				// after a caught-up one served the block.
				const searchRound = search['current-round'];
				if (
					probeResult &&
					typeof searchRound === 'number' &&
					Number.isFinite(searchRound) &&
					searchRound >= outcome.lastValid
				) {
					return { status: 'expired', txIds: outcome.txIds };
				}
			}
			await pause(intervalMs, signal);
		}
		return outcome;
	}

	let onAbort: (() => void) | undefined;
	const aborted = new Promise<TrackedOutcome>((resolve) => {
		onAbort = () => resolve(outcome);
		signal?.addEventListener('abort', onAbort, { once: true });
	});
	try {
		// Resolve promptly even if a lookup is still in flight when the modal closes.
		return await Promise.race([poll(), aborted]);
	} finally {
		if (onAbort) signal?.removeEventListener('abort', onAbort);
	}
}

export function retryable(outcomes: readonly (TrackedOutcome | undefined)[]): number[] {
	return outcomes.flatMap((outcome, index) =>
		outcome?.status === 'rejected' || outcome?.status === 'expired' ? [index] : []
	);
}
