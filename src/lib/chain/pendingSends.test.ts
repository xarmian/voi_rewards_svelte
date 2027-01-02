import algosdk from 'algosdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retryRecipients, sendGroups } from './groupSend';
import * as sendAndConfirmModule from './sendAndConfirm';
import { groupInfo, retryable, type Outcome, type TrackingDependencies } from './sendAndConfirm';
import {
	addPending,
	createOutcomeHandler,
	createPendingTracker,
	loadPending,
	removePending,
	type PendingSendRecord
} from './pendingSends';

function fakeStorage() {
	const data = new Map<string, string>();
	return {
		getItem: vi.fn((key: string) => data.get(key) ?? null),
		setItem: vi.fn((key: string, value: string) => {
			data.set(key, value);
		}),
		removeItem: vi.fn((key: string) => {
			data.delete(key);
		})
	};
}

const key = (wallet = 'sender') => `voirewards:pending-sends:${wallet}`;
const record = (overrides: Partial<PendingSendRecord> = {}): PendingSendRecord => ({
	kind: 'send',
	wallet: 'sender',
	txIds: ['tx-a', 'tx-b'],
	firstTxId: 'tx-a',
	lastValid: 100,
	recipients: [{ address: 'destination', amount: '1.25' }],
	symbol: 'VOI',
	createdAt: 123,
	...overrides
});

describe('pending send storage', () => {
	it('round-trips send and bridge records', () => {
		const storage = fakeStorage();
		const records = [record(), record({ kind: 'bridge', firstTxId: 'bridge', txIds: ['bridge'] })];
		for (const entry of records) addPending(entry, storage);
		expect(loadPending('sender', storage)).toEqual(records);
	});

	it.each(['{bad json', '{}', 'null'])('returns [] for %s', (saved) => {
		const storage = fakeStorage();
		storage.setItem(key(), saved);
		expect(loadPending('sender', storage)).toEqual([]);
	});

	it('handles throwing reads, writes, removals and localStorage access', () => {
		const storage = fakeStorage();
		storage.getItem.mockImplementation(() => {
			throw new Error('blocked');
		});
		expect(loadPending('sender', storage)).toEqual([]);
		storage.setItem.mockImplementation(() => {
			throw new Error('full');
		});
		storage.removeItem.mockImplementation(() => {
			throw new Error('blocked');
		});
		expect(() => addPending(record(), storage)).not.toThrow();
		expect(() => removePending('sender', 'tx-a', storage)).not.toThrow();
		const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
		Object.defineProperty(globalThis, 'localStorage', {
			configurable: true,
			get() {
				throw new Error('blocked');
			}
		});
		try {
			expect(loadPending('sender')).toEqual([]);
			expect(() => addPending(record())).not.toThrow();
			expect(() => removePending('sender', 'tx-a')).not.toThrow();
		} finally {
			if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
			else Reflect.deleteProperty(globalThis, 'localStorage');
		}
	});

	it.each([
		null,
		{},
		record({ kind: 'wrong' as 'send' }),
		record({ wallet: 'other' }),
		record({ txIds: [] }),
		record({ txIds: [42 as unknown as string] }),
		record({ firstTxId: 42 as unknown as string }),
		record({ lastValid: Infinity }),
		record({ recipients: [{ address: 'recipient', amount: 1 as unknown as string }] }),
		record({ symbol: null as unknown as string }),
		record({ createdAt: NaN })
	])('drops only the malformed element %#', (invalid) => {
		const storage = fakeStorage();
		const valid = [record(), record({ firstTxId: 'second', txIds: ['second'] })];
		storage.setItem(key(), JSON.stringify([valid[0], invalid, valid[1]]));
		expect(loadPending('sender', storage)).toEqual(valid);
	});

	it('isolates wallets', () => {
		const storage = fakeStorage();
		addPending(record(), storage);
		addPending(record({ wallet: 'other' }), storage);
		removePending('sender', 'tx-a', storage);
		expect(loadPending('sender', storage)).toEqual([]);
		expect(loadPending('other', storage)).toEqual([record({ wallet: 'other' })]);
	});

	it('dedupes by firstTxId and removes the key after the last removal', () => {
		const storage = fakeStorage();
		addPending(record(), storage);
		addPending(record(), storage);
		addPending(record({ firstTxId: 'second', txIds: ['second'] }), storage);
		expect(loadPending('sender', storage)).toHaveLength(2);
		removePending('sender', 'second', storage);
		expect(loadPending('sender', storage)).toEqual([record()]);
		removePending('sender', 'tx-a', storage);
		expect(storage.getItem(key())).toBeNull();
	});
});

describe('pending send tracker', () => {
	let storage: ReturnType<typeof fakeStorage>;
	let deps: TrackingDependencies;
	const trackers: ReturnType<typeof createPendingTracker>[] = [];
	function tracker(onChange = vi.fn(), kind: PendingSendRecord['kind'] = 'send') {
		const result = createPendingTracker({
			kind,
			wallet: 'sender',
			storage,
			deps,
			intervalMs: 1,
			onChange
		});
		trackers.push(result);
		return result;
	}
	beforeEach(() => {
		vi.useFakeTimers();
		storage = fakeStorage();
		deps = {
			pendingInfo: vi.fn(async () => ({})),
			indexerSearch: vi.fn(async () => ({ 'current-round': 50, transactions: [] })),
			algodRound: vi.fn(async () => 50),
			indexerHasBlock: vi.fn(async () => false)
		};
	});
	afterEach(() => {
		for (const active of trackers.splice(0)) active.stop();
		vi.useRealTimers();
	});

	function sendFixture() {
		const account = algosdk.generateAccount();
		const group = [
			algosdk
				.makePaymentTxnWithSuggestedParamsFromObject({
					sender: account.addr,
					receiver: account.addr,
					amount: 1,
					suggestedParams: {
						fee: 1000,
						minFee: 1000,
						flatFee: true,
						firstValid: 1,
						lastValid: 100,
						genesisID: 'voimain-v1.0',
						genesisHash: new Uint8Array(32)
					}
				})
				.signTxn(account.sk)
		];
		const expected = record(groupInfo(group));
		const onChange = vi.fn();
		const active = tracker(onChange);
		const hooks = createOutcomeHandler({
			tracker: active,
			record: (pending) =>
				record({
					txIds: pending.txIds,
					firstTxId: pending.firstTxId,
					lastValid: pending.lastValid
				}),
			signal: new AbortController().signal,
			onOutcome: vi.fn()
		});
		return { group, expected, active, hooks, onChange };
	}

	it('stores the record before send resolves without starting tracking', async () => {
		const { group, expected, active, hooks, onChange } = sendFixture();
		const submission = Promise.withResolvers<void>();
		const sending = sendGroups([group], {
			...hooks,
			send: () => submission.promise,
			waitForConfirmation: async () => ({ 'confirmed-round': 5 })
		});
		try {
			await vi.advanceTimersByTimeAsync(0);
			expect(loadPending('sender', storage)).toEqual([expected]);
			expect(active.entries()).toEqual([]);
			expect(onChange).not.toHaveBeenCalled();
			expect(deps.pendingInfo).not.toHaveBeenCalled();
		} finally {
			submission.resolve();
			await sending;
		}
	});

	it('resumes a persisted in-flight send on a new tracker after reload', async () => {
		const { group, expected, hooks } = sendFixture();
		const submission = Promise.withResolvers<void>();
		const sending = sendGroups([group], {
			...hooks,
			send: () => submission.promise,
			waitForConfirmation: async () => ({ 'confirmed-round': 5 })
		});
		try {
			await vi.advanceTimersByTimeAsync(0);
			vi.mocked(deps.pendingInfo).mockResolvedValue({ 'confirmed-round': 5 });
			const reloaded = tracker();
			reloaded.resume();
			await vi.advanceTimersByTimeAsync(0);
			expect(reloaded.entries()).toEqual([
				{ record: expected, status: 'confirmed', confirmedRound: 5 }
			]);
			expect(loadPending('sender', storage)).toEqual([]);
		} finally {
			submission.resolve();
			await sending;
		}
	});

	it.each(['rejected', 'confirmed'] as const)(
		'clears the persisted record on a %s send outcome',
		async (status) => {
			const { group, expected, active, hooks, onChange } = sendFixture();
			const outcomes = await sendGroups([group], {
				...hooks,
				send: async () => {
					expect(loadPending('sender', storage)).toEqual([expected]);
					if (status === 'rejected')
						throw Object.assign(
							new Error(`TransactionPool.Remember: transaction ${'A'.repeat(52)}: refused`),
							{
								response: { status: 400 }
							}
						);
				},
				waitForConfirmation: async () => ({ 'confirmed-round': 5 })
			});
			expect(outcomes[0].status).toBe(status);
			expect(loadPending('sender', storage)).toEqual([
				status === 'rejected' ? { ...expected, refused: true } : expected
			]);
			hooks.resultsShown();
			expect(loadPending('sender', storage)).toEqual([]);
			expect(active.entries()).toEqual([]);
			expect(onChange).not.toHaveBeenCalled();
		}
	);

	it('settles a resumed poll as rejected even after the send signal aborts', async () => {
		const onChange = vi.fn();
		const active = tracker(onChange);
		const lookup = Promise.withResolvers<{ 'confirmed-round'?: number }>();
		vi.mocked(deps.pendingInfo).mockReturnValue(lookup.promise);
		const controller = new AbortController();
		const onOutcome = vi.fn();
		const hooks = createOutcomeHandler({
			tracker: active,
			record: () => record(),
			signal: controller.signal,
			onOutcome
		});
		hooks.beforeSend({ status: 'pending', ...groupInfoForRecord() }, 0);
		active.resume();
		await vi.advanceTimersByTimeAsync(0);
		expect(active.entries()[0].status).toBe('pending');
		expect(deps.pendingInfo).toHaveBeenCalledOnce();
		onChange.mockClear();
		controller.abort();
		hooks.onOutcome({ status: 'rejected', txIds: record().txIds, error: 'refused' }, 0);
		const expected = [{ record: record(), status: 'rejected' }];
		expect(active.entries()).toEqual(expected);
		expect(loadPending('sender', storage)).toEqual([]);
		expect(onChange).toHaveBeenCalledExactlyOnceWith(expected);
		expect(onOutcome).not.toHaveBeenCalled();
		lookup.resolve({ 'confirmed-round': 99 });
		await vi.advanceTimersByTimeAsync(10);
		expect(active.entries()).toEqual(expected);
		expect(loadPending('sender', storage)).toEqual([]);
		expect(onChange).toHaveBeenCalledOnce();
		expect(deps.pendingInfo).toHaveBeenCalledOnce();
	});

	it('tracks a refused payment again when it is resent with the same ID', async () => {
		const closed = tracker();
		closed.persist(record());
		closed.stop();
		closed.refuse('tx-a');
		expect(loadPending('sender', storage)).toEqual([record({ refused: true })]);
		closed.persist(record());
		vi.mocked(deps.pendingInfo).mockResolvedValue({ 'confirmed-round': 5 });
		const reopened = tracker();
		reopened.resume();
		await vi.advanceTimersByTimeAsync(0);
		expect(reopened.entries()).toEqual([
			{ record: record(), status: 'confirmed', confirmedRound: 5 }
		]);
	});

	it('never turns a confirmed payment into a refused one', async () => {
		vi.mocked(deps.pendingInfo).mockResolvedValue({ 'confirmed-round': 5 });
		const active = tracker();
		active.persist(record());
		active.resume();
		await vi.advanceTimersByTimeAsync(0);
		active.refuse('tx-a');
		expect(active.entries()).toEqual([
			{ record: record(), status: 'confirmed', confirmedRound: 5 }
		]);
	});

	it('shows a refusal that arrives after the window was reopened', async () => {
		const closed = tracker();
		closed.persist(record());
		closed.stop();
		const reopened = tracker();
		reopened.resume();
		await vi.advanceTimersByTimeAsync(0);
		expect(reopened.entries().map((entry) => entry.status)).toEqual(['pending']);
		closed.refuse('tx-a');
		await vi.advanceTimersByTimeAsync(10);
		expect(reopened.entries()).toEqual([{ record: record(), status: 'rejected' }]);
		expect(loadPending('sender', storage)).toEqual([]);
		const polls = vi.mocked(deps.pendingInfo).mock.calls.length;
		await vi.advanceTimersByTimeAsync(10);
		expect(deps.pendingInfo).toHaveBeenCalledTimes(polls);
	});

	it('shows a refusal that arrived while closed in the next window only', () => {
		const active = tracker();
		active.persist(record());
		active.resume();
		active.stop();
		active.refuse('tx-a');
		active.stop();
		active.resume();
		expect(active.entries().map((entry) => entry.status)).toEqual(['rejected']);
		active.stop();
		active.resume();
		expect(active.entries()).toEqual([]);
	});

	it('shows a send confirmed after the dialog closed when it is reopened', async () => {
		const closed = tracker();
		const controller = new AbortController();
		const onOutcome = vi.fn();
		const hooks = createOutcomeHandler({
			tracker: closed,
			record: () => record(),
			signal: controller.signal,
			onOutcome
		});
		hooks.beforeSend({ status: 'pending', ...groupInfoForRecord() }, 0);
		controller.abort();
		closed.stop();
		hooks.onOutcome({ status: 'confirmed', txIds: record().txIds, confirmedRound: 5 }, 0);
		expect(loadPending('sender', storage)).toEqual([record()]);
		expect(onOutcome).not.toHaveBeenCalled();

		vi.mocked(deps.pendingInfo).mockResolvedValue({ 'confirmed-round': 5 });
		const reopened = tracker();
		reopened.resume();
		await vi.advanceTimersByTimeAsync(0);
		expect(reopened.entries()).toEqual([
			{ record: record(), status: 'confirmed', confirmedRound: 5 }
		]);
		expect(storage.getItem(key())).toBeNull();
	});

	it('shows every group of a send closed before all of them finished', async () => {
		const groups = [record(), record({ txIds: ['tx-c'], firstTxId: 'tx-c' })];
		const closed = tracker();
		const controller = new AbortController();
		const onOutcome = vi.fn();
		const hooks = createOutcomeHandler({
			tracker: closed,
			record: (_, index) => groups[index],
			signal: controller.signal,
			onOutcome
		});
		groups.forEach(({ txIds, firstTxId, lastValid }, index) =>
			hooks.beforeSend({ status: 'pending', txIds, firstTxId, lastValid }, index)
		);
		const first: Outcome = { status: 'confirmed', txIds: groups[0].txIds, confirmedRound: 5 };
		hooks.onOutcome(first, 0);
		controller.abort();
		closed.stop();
		hooks.onOutcome({ status: 'confirmed', txIds: groups[1].txIds, confirmedRound: 5 }, 1);
		expect(onOutcome).toHaveBeenCalledExactlyOnceWith(first, 0);

		vi.mocked(deps.pendingInfo).mockResolvedValue({ 'confirmed-round': 5 });
		const reopened = tracker();
		reopened.resume();
		await vi.advanceTimersByTimeAsync(0);
		expect(reopened.entries()).toEqual(
			groups.map((entry) => ({ record: entry, status: 'confirmed', confirmedRound: 5 }))
		);
		expect(storage.getItem(key())).toBeNull();
	});

	it('keeps a group with an unclear result until the results are shown', async () => {
		const groups = [record(), record({ txIds: ['tx-c'], firstTxId: 'tx-c' })];
		vi.mocked(deps.pendingInfo).mockResolvedValue({ 'confirmed-round': 5 });
		const closed = tracker();
		const controller = new AbortController();
		const hooks = createOutcomeHandler({
			tracker: closed,
			record: (_, index) => groups[index],
			signal: controller.signal,
			onOutcome: vi.fn()
		});
		const pending = groups.map(({ txIds, firstTxId, lastValid }) => ({
			status: 'pending' as const,
			txIds,
			firstTxId,
			lastValid
		}));
		pending.forEach(hooks.beforeSend);
		hooks.onOutcome(pending[0], 0);
		await vi.advanceTimersByTimeAsync(10);
		controller.abort();
		closed.stop();
		expect(loadPending('sender', storage)).toEqual(groups);

		const reopened = tracker();
		reopened.resume();
		await vi.advanceTimersByTimeAsync(0);
		expect(reopened.entries()).toEqual(
			groups.map((entry) => ({ record: entry, status: 'confirmed', confirmedRound: 5 }))
		);
	});

	it('leaves records of the other kind alone', async () => {
		const bridge = record({ kind: 'bridge', txIds: ['bridge'], firstTxId: 'bridge' });
		addPending(record(), storage);
		addPending(bridge, storage);
		vi.mocked(deps.pendingInfo).mockResolvedValue({ 'confirmed-round': 5 });
		const active = tracker(vi.fn(), 'send');
		active.resume();
		await vi.advanceTimersByTimeAsync(0);
		expect(active.entries()).toEqual([
			{ record: record(), status: 'confirmed', confirmedRound: 5 }
		]);
		expect(loadPending('sender', storage)).toEqual([bridge]);
	});

	it('settles a resumed poll as confirmed once the results are shown', async () => {
		const active = tracker();
		const lookup = Promise.withResolvers<{ 'confirmed-round'?: number }>();
		vi.mocked(deps.pendingInfo).mockReturnValue(lookup.promise);
		const onOutcome = vi.fn();
		const hooks = createOutcomeHandler({
			tracker: active,
			record: () => record(),
			signal: new AbortController().signal,
			onOutcome
		});
		hooks.beforeSend({ status: 'pending', ...groupInfoForRecord() }, 0);
		active.resume();
		await vi.advanceTimersByTimeAsync(0);
		expect(deps.pendingInfo).toHaveBeenCalledOnce();
		hooks.onOutcome({ status: 'confirmed', txIds: record().txIds, confirmedRound: 5 }, 0);
		expect(onOutcome).toHaveBeenCalledOnce();
		expect(loadPending('sender', storage)).toEqual([record()]);
		hooks.resultsShown();
		const expected = [{ record: record(), status: 'confirmed', confirmedRound: 5 }];
		expect(active.entries()).toEqual(expected);
		expect(storage.getItem(key())).toBeNull();
		lookup.resolve({ 'confirmed-round': 99 });
		await vi.advanceTimersByTimeAsync(10);
		expect(active.entries()).toEqual(expected);
		expect(deps.pendingInfo).toHaveBeenCalledOnce();
	});

	function groupInfoForRecord() {
		const { txIds, firstTxId, lastValid } = record();
		return { txIds, firstTxId, lastValid };
	}

	it('persists beforeSend on a stopped tracker with an aborted signal without tracking', () => {
		const onChange = vi.fn();
		const active = tracker(onChange);
		active.stop();
		const controller = new AbortController();
		controller.abort();
		const hooks = createOutcomeHandler({
			tracker: active,
			record: () => record(),
			signal: controller.signal,
			onOutcome: vi.fn()
		});
		hooks.beforeSend({ status: 'pending', ...groupInfoForRecord() }, 0);
		expect(loadPending('sender', storage)).toEqual([record()]);
		expect(active.entries()).toEqual([]);
		expect(onChange).not.toHaveBeenCalled();
		expect(deps.pendingInfo).not.toHaveBeenCalled();
	});

	it('tracks a pending wait outcome without duplicating the persisted record', async () => {
		const { group, expected, active, hooks } = sendFixture();
		const outcomes = await sendGroups([group], {
			...hooks,
			send: async () => ({}),
			waitForConfirmation: async () => {
				throw new Error('wait timed out');
			}
		});
		expect(outcomes[0].status).toBe('pending');
		hooks.resultsShown();
		expect(loadPending('sender', storage)).toEqual([expected]);
		expect(active.entries()).toEqual([{ record: expected, status: 'pending' }]);
	});

	it('forwards every dependency to trackPending', async () => {
		const spy = vi.spyOn(sendAndConfirmModule, 'trackPending');
		try {
			const active = tracker();
			const result = active.add(record());
			await vi.advanceTimersByTimeAsync(0);
			expect(spy.mock.calls[0][1].indexerSearch).toBe(deps.indexerSearch);
			expect(deps.pendingInfo).toHaveBeenCalledWith('tx-a');
			expect(spy.mock.calls[0][1].algodRound).toBe(deps.algodRound);
			expect(spy.mock.calls[0][1].indexerHasBlock).toBe(deps.indexerHasBlock);
			expect(deps.algodRound).toHaveBeenCalled();
			active.stop();
			await result;
		} finally {
			spy.mockRestore();
		}
	});

	it.each(['confirmed', 'expired'] as const)(
		'persists first, then retains a final %s entry in memory',
		async (status) => {
			deps.pendingInfo = vi.fn(async () => {
				expect(loadPending('sender', storage)).toEqual([record()]);
				return status === 'confirmed' ? { 'confirmed-round': 80 } : {};
			});
			if (status === 'expired') {
				deps.indexerSearch = async () => ({ 'current-round': 101, transactions: [] });
				vi.mocked(deps.algodRound).mockResolvedValue(101);
				vi.mocked(deps.indexerHasBlock).mockResolvedValue(true);
			}
			const onChange = vi.fn();
			const active = tracker(onChange);
			expect((await active.add(record())).status).toBe(status);
			expect(storage.getItem(key())).toBeNull();
			expect(active.entries()).toEqual([
				{ record: record(), status, ...(status === 'confirmed' ? { confirmedRound: 80 } : {}) }
			]);
			expect(onChange).toHaveBeenLastCalledWith(active.entries());
			expect(onChange).toHaveBeenCalledTimes(2);
		}
	);

	it('close and reopen preserves the record, stops polling, and resumes on a new tracker', async () => {
		const first = tracker();
		const pending = first.add(record());
		await vi.advanceTimersByTimeAsync(3);
		first.stop();
		const pendingOutcome = await pending;
		expect(pendingOutcome.status).toBe('pending');
		expect(retryable([pendingOutcome])).toEqual([]);
		expect(loadPending('sender', storage)).toEqual([record()]);
		const polls = vi.mocked(deps.pendingInfo).mock.calls.length;
		await vi.advanceTimersByTimeAsync(10);
		expect(deps.pendingInfo).toHaveBeenCalledTimes(polls);
		const reopened = tracker();
		reopened.resume();
		await vi.advanceTimersByTimeAsync(2);
		expect(vi.mocked(deps.pendingInfo).mock.calls.length).toBeGreaterThan(polls);
		expect(reopened.entries()).toEqual([{ record: record(), status: 'pending' }]);
		vi.mocked(deps.pendingInfo).mockResolvedValue({ 'confirmed-round': 90 });
		await vi.advanceTimersByTimeAsync(1);
		expect(reopened.entries()[0].status).toBe('confirmed');
		expect(loadPending('sender', storage)).toEqual([]);
	});

	it('add on a stopped tracker persists without polling', async () => {
		const active = tracker();
		active.stop();
		expect((await active.add(record())).status).toBe('pending');
		await vi.advanceTimersByTimeAsync(3);
		expect(loadPending('sender', storage)).toEqual([record()]);
		expect(deps.pendingInfo).not.toHaveBeenCalled();
	});

	it('resume twice and duplicate add never start duplicate polls', async () => {
		addPending(record(), storage);
		const onChange = vi.fn();
		const active = tracker(onChange);
		active.resume();
		active.resume();
		void active.add(record());
		await vi.advanceTimersByTimeAsync(0);
		expect(deps.pendingInfo).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledTimes(3);
		await vi.advanceTimersByTimeAsync(1);
		expect(deps.pendingInfo).toHaveBeenCalledTimes(2);
	});

	it('resumes the same tracker immediately after stop without a stale poll overwriting it', async () => {
		const active = tracker();
		const old = active.add(record());
		active.stop();
		active.resume();
		vi.mocked(deps.pendingInfo).mockResolvedValue({ 'confirmed-round': 91 });
		await old;
		await vi.advanceTimersByTimeAsync(1);
		expect(active.entries()[0].status).toBe('confirmed');
	});

	it('tracks entries independently and exposes snapshots', async () => {
		const active = tracker();
		const first = active.add(record());
		void active.add(record({ firstTxId: 'second', txIds: ['second'] }));
		vi.mocked(deps.pendingInfo).mockImplementation(async (id) =>
			id === 'tx-a' ? { 'confirmed-round': 90 } : {}
		);
		await vi.advanceTimersByTimeAsync(2);
		await first;
		expect(active.entries().map((entry) => entry.status)).toEqual(['confirmed', 'pending']);
		const snapshot = active.entries();
		snapshot.pop();
		snapshot[0].status = 'expired';
		expect(active.entries().map((entry) => entry.status)).toEqual(['confirmed', 'pending']);
	});

	it('keeps the saved record when a pending outcome arrives after the send signal aborts', async () => {
		const active = tracker();
		active.stop();
		const controller = new AbortController();
		controller.abort();
		const onOutcome = vi.fn();
		const handler = createOutcomeHandler({
			tracker: active,
			record: () => record(),
			signal: controller.signal,
			onOutcome
		});
		handler.beforeSend({ status: 'pending', ...groupInfoForRecord() }, 0);
		handler.onOutcome({ status: 'pending', ...groupInfoForRecord() }, 0);
		expect(loadPending('sender', storage)).toEqual([record()]);
		expect(onOutcome).not.toHaveBeenCalled();
	});

	it('keeps group A tracked while only rejected group B is retried', async () => {
		const account = algosdk.generateAccount();
		const groups = [1, 2].map((amount) => [
			algosdk
				.makePaymentTxnWithSuggestedParamsFromObject({
					sender: account.addr,
					receiver: account.addr,
					amount,
					suggestedParams: {
						fee: 1000,
						minFee: 1000,
						flatFee: true,
						firstValid: 1,
						lastValid: 100,
						genesisID: 'voimain-v1.0',
						genesisHash: new Uint8Array(32)
					}
				})
				.signTxn(account.sk)
		]);
		const recipients = [[{ address: 'A', amount: '1' }], [{ address: 'B', amount: '2' }]];
		const active = tracker();
		const send = vi.fn(async (group: Uint8Array[]) => {
			if (group[0] === groups[1][0])
				throw Object.assign(
					new Error(`TransactionPool.Remember: transaction ${'A'.repeat(52)}: refused`),
					{
						response: { status: 400 }
					}
				);
		});
		const waitForConfirmation = async () => {
			throw new Error('lost wait');
		};
		const outcomes: Outcome[] = [];
		const hooks = createOutcomeHandler({
			tracker: active,
			record: (pending, index) => record({ ...pending, recipients: recipients[index] }),
			signal: new AbortController().signal,
			onOutcome: (outcome, index) => {
				outcomes[index] = outcome;
			}
		});
		await sendGroups(groups, { send, waitForConfirmation, ...hooks });
		hooks.resultsShown();
		expect(retryRecipients(outcomes, recipients)).toEqual(recipients[1]);
		const retryGroups = retryRecipients(outcomes, groups);
		const polls = vi.mocked(deps.pendingInfo).mock.calls.length;
		send.mockClear();
		await sendGroups([retryGroups], { send, waitForConfirmation });
		expect(send).toHaveBeenCalledTimes(1);
		expect(send).toHaveBeenCalledWith(groups[1]);
		expect(send).not.toHaveBeenCalledWith(groups[0]);
		await vi.advanceTimersByTimeAsync(3);
		expect(active.entries()[0].status).toBe('pending');
		expect(vi.mocked(deps.pendingInfo).mock.calls.length).toBeGreaterThan(polls);
		expect(deps.pendingInfo).toHaveBeenLastCalledWith(outcomes[0].txIds[0]);
	});
});
