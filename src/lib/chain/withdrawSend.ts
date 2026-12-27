import type algosdk from 'algosdk';
import {
	clearPendingWithdrawal,
	getPendingWithdrawal,
	rememberPendingWithdrawal,
	type PendingWithdrawalStorage
} from './pendingWithdrawals';
import { groupInfo, sendAndConfirm, type SendDependencies } from './sendAndConfirm';

export type WithdrawSendOutcome =
	| { status: 'not-signed'; error: string }
	| { status: 'not-recorded'; error: string }
	| { status: 'rejected'; txId: string; error: string }
	| { status: 'confirmed'; txId: string; confirmedRound: number }
	| { status: 'pending'; txId: string; lastValid: number };

export function canOfferWithdraw(input: {
	status: string;
	wallet: string | undefined;
	contractId: number;
	storage?: PendingWithdrawalStorage;
}): boolean {
	return (
		input.status === 'idle' &&
		!!input.wallet &&
		!getPendingWithdrawal(input.wallet, input.contractId, input.storage)
	);
}

// Web Locks is exclusive per origin, across tabs and workers. Without it (an old browser, SSR) the
// run is direct and the read and the write can interleave with another tab's, so there the check only
// catches a record that already exists.
async function withRecordLock<T>(run: () => T): Promise<T> {
	const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
	if (!locks?.request) return run();
	return locks.request('voirewards:pending-withdrawal', async () => run());
}

export async function sendWithdrawal(
	input: { wallet: string; contractId: number; txns: algosdk.Transaction[] },
	deps: {
		// Signs as the account captured when the withdrawal was confirmed (input.wallet), whatever
		// the picker does meanwhile, so the hold below is always keyed by the account that signed.
		sign(groups: algosdk.Transaction[][]): Promise<Uint8Array[] | null | undefined>;
		send: SendDependencies;
		now?(): number;
		storage?: PendingWithdrawalStorage;
		// Runs the record check-and-write exclusively across tabs; defaults to the Web Locks API.
		lock?<T>(run: () => T): Promise<T>;
	}
): Promise<WithdrawSendOutcome> {
	let signed: Uint8Array[];
	let info: ReturnType<typeof groupInfo>;
	try {
		const result = await deps.sign([input.txns]);
		if (!result?.length) return { status: 'not-signed', error: 'Signature was rejected' };
		signed = result;
		info = groupInfo(signed);
		if (
			input.txns.length !== info.txIds.length ||
			input.txns.some((txn, index) => txn.txID() !== info.txIds[index])
		) {
			return {
				status: 'not-signed',
				error: 'The wallet returned a different transaction group, so nothing was sent.'
			};
		}
	} catch (error) {
		return {
			status: 'not-signed',
			error: error instanceof Error && error.message ? error.message : 'Signature was rejected'
		};
	}

	const pending = { status: 'pending', txId: info.firstTxId, lastValid: info.lastValid } as const;
	// Separate localStorage reads and writes are not atomic across tabs, so the read of the live record
	// and the write of this one run under one origin-wide lock: the second tab to get it sees the
	// first's record and sends nothing instead of replacing the record that tracks the first send.
	let claimRan = false;
	const claim = (): WithdrawSendOutcome | undefined => {
		claimRan = true;
		const live = getPendingWithdrawal(input.wallet, input.contractId, deps.storage);
		if (live && live.txId !== info.firstTxId) {
			return {
				status: 'not-recorded',
				error: 'Another withdrawal for this contract is already pending, so nothing was sent.'
			};
		}
		try {
			rememberPendingWithdrawal(
				input.wallet,
				input.contractId,
				{
					txId: info.firstTxId,
					lastValid: info.lastValid,
					createdAt: (deps.now ?? Date.now)()
				},
				deps.storage
			);
		} catch {
			return {
				status: 'not-recorded',
				error: "Couldn't save the pending withdrawal, so nothing was sent."
			};
		}
		return undefined;
	};
	let refused: WithdrawSendOutcome | undefined;
	try {
		refused = await (deps.lock ?? withRecordLock)(claim);
	} catch {
		return {
			status: 'not-recorded',
			error: "Couldn't save the pending withdrawal, so nothing was sent."
		};
	}
	if (refused) return refused;
	// A lock that returned without running the step wrote no record: sending would be unrecorded.
	if (!claimRan) {
		return {
			status: 'not-recorded',
			error: "Couldn't save the pending withdrawal, so nothing was sent."
		};
	}

	try {
		const outcome = await sendAndConfirm(signed, deps.send);
		if (outcome.status === 'rejected' || outcome.status === 'confirmed') {
			clearPendingWithdrawal(input.wallet, input.contractId, info.firstTxId, deps.storage);
			return outcome.status === 'rejected'
				? { status: 'rejected', txId: info.firstTxId, error: outcome.error }
				: { status: 'confirmed', txId: info.firstTxId, confirmedRound: outcome.confirmedRound };
		}
	} catch {
		// Once signed and recorded, an unexpected failure cannot prove nothing was sent.
	}
	return pending;
}
