import {
	trackPending,
	type Outcome,
	type PendingOutcome,
	type TrackedOutcome,
	type TrackingDependencies
} from './sendAndConfirm';

export type PendingSendRecord = {
	kind: 'send' | 'bridge';
	wallet: string;
	txIds: string[];
	firstTxId: string;
	lastValid: number;
	recipients: { address: string; amount: string }[];
	symbol: string;
	createdAt: number;
	// The node refused this payment and no window has shown that yet.
	refused?: true;
};

type PendingStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const key = (wallet: string) => `voirewards:pending-sends:${wallet}`;

function validRecord(value: unknown, wallet: string): value is PendingSendRecord {
	if (typeof value !== 'object' || value === null) return false;
	const entry = value as Partial<PendingSendRecord>;
	return (
		(entry.kind === 'send' || entry.kind === 'bridge') &&
		entry.wallet === wallet &&
		Array.isArray(entry.txIds) &&
		entry.txIds.length > 0 &&
		entry.txIds.every((id) => typeof id === 'string') &&
		typeof entry.firstTxId === 'string' &&
		typeof entry.lastValid === 'number' &&
		Number.isFinite(entry.lastValid) &&
		Array.isArray(entry.recipients) &&
		entry.recipients.every(
			(recipient) =>
				typeof recipient === 'object' &&
				recipient !== null &&
				typeof recipient.address === 'string' &&
				typeof recipient.amount === 'string'
		) &&
		typeof entry.symbol === 'string' &&
		typeof entry.createdAt === 'number' &&
		Number.isFinite(entry.createdAt) &&
		(entry.refused === undefined || entry.refused === true)
	);
}

export function loadPending(wallet: string, storage?: PendingStorage): PendingSendRecord[] {
	try {
		const saved: unknown = JSON.parse(
			(storage ?? globalThis.localStorage)?.getItem(key(wallet)) ?? '[]'
		);
		return Array.isArray(saved) ? saved.filter((entry) => validRecord(entry, wallet)) : [];
	} catch {
		return [];
	}
}

export function addPending(record: PendingSendRecord, storage?: PendingStorage): void {
	try {
		// A refused transaction can be sent again with the same ID. The new attempt replaces it.
		const records = loadPending(record.wallet, storage).filter(
			(entry) => entry.firstTxId !== record.firstTxId || !entry.refused
		);
		if (!records.some((entry) => entry.firstTxId === record.firstTxId)) records.push(record);
		(storage ?? globalThis.localStorage)?.setItem(key(record.wallet), JSON.stringify(records));
	} catch {
		/* Storage is optional, including access to localStorage itself. */
	}
}

export function removePending(wallet: string, firstTxId: string, storage?: PendingStorage): void {
	try {
		const records = loadPending(wallet, storage).filter((entry) => entry.firstTxId !== firstTxId);
		const target = storage ?? globalThis.localStorage;
		if (records.length) target?.setItem(key(wallet), JSON.stringify(records));
		else target?.removeItem(key(wallet));
	} catch {
		/* Storage is optional. */
	}
}

// Only marks a record that is still saved, so a payment already shown does not come back.
function markRefused(wallet: string, firstTxId: string, storage?: PendingStorage): void {
	try {
		const records = loadPending(wallet, storage);
		const record = records.find((entry) => entry.firstTxId === firstTxId);
		if (!record) return;
		record.refused = true;
		(storage ?? globalThis.localStorage)?.setItem(key(wallet), JSON.stringify(records));
	} catch {
		/* Storage is optional. */
	}
}

export type PendingSendEntry = {
	record: PendingSendRecord;
	status: 'pending' | 'confirmed' | 'expired' | 'rejected';
	confirmedRound?: number;
};

export type PendingTracker = {
	persist(record: PendingSendRecord): void;
	settle(
		firstTxId: string,
		outcome: { status: 'confirmed'; confirmedRound: number } | { status: 'rejected' }
	): void;
	/** Record that the node refused a payment, and keep that saved until a window shows it. */
	refuse(firstTxId: string): void;
	add(record: PendingSendRecord): Promise<TrackedOutcome>;
	resume(): void;
	stop(): void;
	entries(): PendingSendEntry[];
};

function pendingOutcome(record: PendingSendRecord): PendingOutcome {
	return {
		status: 'pending',
		txIds: record.txIds,
		firstTxId: record.firstTxId,
		lastValid: record.lastValid
	};
}

export function createPendingTracker({
	kind,
	wallet,
	deps,
	storage,
	intervalMs,
	onChange
}: {
	kind: PendingSendRecord['kind'];
	wallet: string;
	deps: TrackingDependencies;
	storage?: PendingStorage;
	intervalMs?: number;
	onChange: (entries: PendingSendEntry[]) => void;
}): PendingTracker {
	type Item = {
		entry: PendingSendEntry;
		controller?: AbortController;
		tracking?: Promise<TrackedOutcome>;
	};
	const items = new Map<string, Item>();
	let running = true;
	const entries = () =>
		Array.from(items.values(), ({ entry }) => ({
			...entry,
			record: {
				...entry.record,
				txIds: [...entry.record.txIds],
				recipients: entry.record.recipients.map((recipient) => ({ ...recipient }))
			}
		}));

	function stopPolling(item: Item) {
		item.controller?.abort();
		item.controller = undefined;
		item.tracking = undefined;
	}

	function refuse(firstTxId: string) {
		const item = items.get(firstTxId);
		// The network has this payment, so a refused second copy of it changes nothing.
		if (item?.entry.status === 'confirmed') return;
		if (item) {
			stopPolling(item);
			item.entry = { record: item.entry.record, status: 'rejected' };
			onChange(entries());
		}
		// A running tracker with this entry has a window open that now shows the refusal.
		if (item && running) removePending(wallet, firstTxId, storage);
		else markRefused(wallet, firstTxId, storage);
	}

	function start(item: Item): Promise<TrackedOutcome> {
		const { entry } = item;
		const pending = pendingOutcome(entry.record);
		if (entry.status === 'confirmed') {
			return Promise.resolve({
				status: 'confirmed',
				txIds: pending.txIds,
				confirmedRound: entry.confirmedRound ?? 0
			});
		}
		if (entry.status === 'expired')
			return Promise.resolve({ status: 'expired', txIds: pending.txIds });
		if (entry.status === 'rejected')
			return Promise.resolve({
				status: 'rejected',
				txIds: pending.txIds,
				error: 'Refused by the network'
			});
		if (!running) return Promise.resolve(pending);
		if (item.tracking) return item.tracking;
		const controller = new AbortController();
		item.controller = controller;
		const polled: TrackingDependencies = {
			...deps,
			pendingInfo(txId) {
				// The window that sent this can learn of a refusal after this one opened. It leaves the
				// answer in the saved record.
				const { firstTxId } = entry.record;
				if (
					loadPending(wallet, storage).some(
						(saved) => saved.firstTxId === firstTxId && saved.refused
					)
				)
					refuse(firstTxId);
				return deps.pendingInfo(txId);
			}
		};
		item.tracking = trackPending(pending, polled, { intervalMs, signal: controller.signal })
			.then((outcome) => {
				// A stopped poll may finish after resume has already started a replacement.
				if (controller.signal.aborted || item.controller !== controller) return pending;
				if (outcome.status === 'confirmed' || outcome.status === 'expired') {
					item.entry = {
						record: entry.record,
						status: outcome.status,
						...(outcome.status === 'confirmed' ? { confirmedRound: outcome.confirmedRound } : {})
					};
					removePending(wallet, entry.record.firstTxId, storage);
					onChange(entries());
				}
				return outcome;
			})
			.finally(() => {
				if (item.controller === controller) {
					item.controller = undefined;
					item.tracking = undefined;
				}
			});
		return item.tracking;
	}

	return {
		persist(record) {
			if (items.get(record.firstTxId)?.entry.status === 'rejected') {
				items.delete(record.firstTxId);
				onChange(entries());
			}
			addPending(record, storage);
		},
		settle(firstTxId, outcome) {
			removePending(wallet, firstTxId, storage);
			const item = items.get(firstTxId);
			if (!item) return;
			stopPolling(item);
			if (outcome.status === 'rejected') items.delete(firstTxId);
			else item.entry = { record: item.entry.record, ...outcome };
			onChange(entries());
		},
		refuse,
		async add(record) {
			addPending(record, storage);
			let item = items.get(record.firstTxId);
			if (!item) {
				item = { entry: { record, status: 'pending' } };
				items.set(record.firstTxId, item);
			} else if (item.entry.status !== 'pending') {
				removePending(wallet, record.firstTxId, storage);
			}
			onChange(entries());
			return start(item);
		},
		resume() {
			running = true;
			for (const record of loadPending(wallet, storage)) {
				if (record.kind !== kind) continue;
				const item = items.get(record.firstTxId);
				if (!item) {
					const status = record.refused ? 'rejected' : 'pending';
					items.set(record.firstTxId, { entry: { record, status } });
				} else if (record.refused && item.entry.status === 'pending') {
					stopPolling(item);
					item.entry = { record, status: 'rejected' };
				}
			}
			onChange(entries());
			for (const [firstTxId, { entry }] of items) {
				if (entry.status === 'rejected') removePending(wallet, firstTxId, storage);
			}
			for (const item of items.values()) void start(item);
		},
		stop() {
			running = false;
			for (const [firstTxId, item] of items) {
				stopPolling(item);
				// Show a refusal once: after a resend it would read as if that had failed too.
				// One that no window has shown is still saved, and resume() loads it.
				if (item.entry.status === 'rejected') items.delete(firstTxId);
			}
		},
		entries
	};
}

// Capture the tracker and display data for both hooks before starting the send.
// Persist before submission. Keep every record saved until resultsShown(), with a refused one
// marked as refused, so that if the modal closes first, the next open can show it.
export function createOutcomeHandler({
	tracker,
	record,
	signal,
	onOutcome
}: {
	tracker: Pick<PendingTracker, 'add' | 'persist' | 'refuse' | 'settle'>;
	record: (outcome: PendingOutcome, index: number) => PendingSendRecord;
	signal: AbortSignal;
	onOutcome: (outcome: Outcome, index: number) => void;
}): {
	beforeSend: (pending: PendingOutcome, index: number) => void;
	onOutcome: (outcome: Outcome, index: number) => void;
	resultsShown: () => void;
} {
	const unshown: { outcome: Outcome; index: number }[] = [];
	return {
		beforeSend(pending, index) {
			tracker.persist(record(pending, index));
		},
		onOutcome(outcome, index) {
			// groupInfo sets firstTxId to txIds[0].
			if (outcome.status === 'rejected') tracker.refuse(outcome.txIds[0]);
			if (signal.aborted) return;
			unshown.push({ outcome, index });
			onOutcome(outcome, index);
		},
		resultsShown() {
			for (const { outcome, index } of unshown) {
				if (outcome.status === 'pending') void tracker.add(record(outcome, index));
				else if (outcome.status === 'rejected')
					tracker.settle(outcome.txIds[0], { status: 'rejected' });
				else
					tracker.settle(outcome.txIds[0], {
						status: 'confirmed',
						confirmedRound: outcome.confirmedRound
					});
			}
		}
	};
}
