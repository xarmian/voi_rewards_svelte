import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { epochRange } from '$lib/epochRewards';
import { REWARDS_ADDRESSES } from '$lib/chain/rewardSenders';
import {
	validatePayouts,
	mergeRewardRows,
	cumulativePayouts,
	completedEpoch,
	liveEpoch,
	loadPayouts,
	loadRewardEpochs,
	loadEligibleStakes,
	loadRewardSupply,
	missingEpochsMessage,
	type RewardEpoch
} from './rewards';
import { getSupplyInfo } from '$lib/stores/accounts';
import { getBlacklistBalance } from '../blacklist';
import { createReadSource, type Source } from '$lib/wallet/read';
vi.mock('$lib/utils', () => ({ getTokensByEpoch: vi.fn(async () => 1400) }));
vi.mock('$lib/stores/accounts', () => ({
	getSupplyInfo: vi.fn(),
	requireAccountInfo: vi.fn()
}));
vi.mock('../blacklist', () => ({ getBlacklistBalance: vi.fn() }));
vi.mock('../dataTable', () => ({
	dataTable: { fetchDateRanges: vi.fn(), fetchData: vi.fn() }
}));
import { dataTable } from '../dataTable';
const address = 'PAGE';
const now = epochRange(66).start.getTime();
const epoch: RewardEpoch = {
	epoch: 62,
	blocks: 12,
	networkBlocks: 120,
	estimate: 140,
	current: false
};
const tx = (txid = 'one', amount = 2_000_000, timestamp = epochRange(63).start.toISOString()) => ({
	txid,
	amount,
	tx_timestamp: timestamp
});
const ready = <T>(value: T): Source<T> => ({ state: 'ready', value, asOf: now });
const payments = (...records: ReturnType<typeof tx>[]) => ready(validatePayouts(records));
const rows = (payouts: Source<ReturnType<typeof validatePayouts>>, epochs = [epoch], at = now) =>
	mergeRewardRows(epochs, payouts, at);
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});
it('distinguishes payout failure from a complete empty result', () => {
	expect(rows({ state: 'error', error: 'offline' })[0]).toMatchObject({
		status: 'Unavailable',
		actual: null,
		estimate: 140
	});
	expect(rows(payments())[0]).toMatchObject({
		status: 'Not found',
		actual: null,
		explanation: 'No payment found in the following week.',
		tone: 'warn'
	});
});
it('shows payouts that are still loading as loading, not as unavailable', () => {
	expect(rows({ state: 'loading' })[0]).toMatchObject({
		status: null,
		actual: null,
		payoutText: 'Loading epoch rewards',
		estimate: 140
	});
});
it('keeps recorded zero payments distinct from absence and estimates', () => {
	expect(rows(payments(tx('zero', 0)))[0]).toMatchObject({
		status: 'Paid',
		actual: 0,
		estimate: 140
	});
	expect(cumulativePayouts(validatePayouts([tx('zero', 0)]))).toEqual([
		expect.objectContaining({ amount: 0, running: 0 })
	]);
});
it('switches Pending to Not found exactly at the exclusive window end', () => {
	const end = epochRange(64).start.getTime();
	expect(rows(payments(), [epoch], end - 1)[0].status).toBe('Pending');
	expect(rows(payments(), [epoch], end)[0].status).toBe('Not found');
});
it('deduplicates and sums payments and attributes a boundary transfer once', () => {
	const payout = payments(
		tx(),
		tx(),
		tx('two', 3_000_000),
		tx('boundary', 4_000_000, epochRange(64).start.toISOString())
	);
	const result = rows(payout, [epoch, { ...epoch, epoch: 63 }]);
	expect(result.map((r) => r.actual)).toEqual([5, 4]);
	expect(result[0].payments.map((p) => p.txid)).toEqual(['one', 'two']);
	expect(cumulativePayouts(payout.value!).at(-1)?.running).toBe(9);
});
it('retains an out-of-window payment in Recorded payouts only', () => {
	const payout = payments(tx('outside', 7_000_000, epochRange(61).start.toISOString()));
	expect(rows(payout)[0].actual).toBeNull();
	expect(rows(payout)[0].payments).toEqual([]);
	expect(cumulativePayouts(payout.value!)).toEqual([
		expect.objectContaining({ txid: 'outside', amount: 7, running: 7 })
	]);
});
it('gives a zero-block week no payout expectation or status', () => {
	for (const payout of [payments(), payments(tx()), { state: 'error', error: 'offline' } as const])
		expect(rows(payout, [{ ...epoch, blocks: 0 }])[0]).toMatchObject({
			status: null,
			payoutText: 'No blocks',
			actual: null,
			payments: []
		});
});
it('incomplete or malformed payments never establish absence or a complete line', () => {
	for (const bad of [tx('', 1), tx('bad', -1), tx('bad', 0.5), tx('bad', 1, 'invalid')]) {
		const result = validatePayouts([tx(), bad]);
		expect(result.complete).toBe(false);
		expect(rows(ready(result))[0].status).toBe('Unavailable');
		expect(cumulativePayouts(result)).toEqual([]);
		expect(result.payments).toHaveLength(1);
	}
});
describe('loadRewardSupply', () => {
	const supply = { 'current-round': 1, 'online-money': 10_000_000, 'total-money': 20_000_000 };
	it('reads algod supply and the blacklist together and returns their difference in VOI', async () => {
		vi.mocked(getSupplyInfo).mockResolvedValue(supply);
		vi.mocked(getBlacklistBalance).mockResolvedValue(4_000_000);
		expect(await loadRewardSupply()).toBe(6);
	});
	it('rejects when the blacklist read fails instead of using online stake alone', async () => {
		vi.mocked(getSupplyInfo).mockResolvedValue(supply);
		vi.mocked(getBlacklistBalance).mockRejectedValue(new Error('proposals API down'));
		await expect(loadRewardSupply()).rejects.toThrow('Eligible stake unavailable');
	});
	it.each([
		['supply is unavailable', null, 0],
		['the blacklist covers all online stake', supply, 10_000_000]
	])('rejects when %s', async (_, value, blacklist) => {
		vi.mocked(getSupplyInfo).mockResolvedValue(value);
		vi.mocked(getBlacklistBalance).mockResolvedValue(blacklist);
		await expect(loadRewardSupply()).rejects.toThrow('Eligible stake unavailable');
	});
});
it('keeps historical eligible stake in VOI and the epoch 61/62 denominator', async () => {
	vi.stubGlobal('fetch', async () =>
		Response.json({ epochs: [{ epoch_number: 62, eligible_online_stake: 1000 }] })
	);
	const stakes = await loadEligibleStakes(address);
	expect(stakes[0].eligible_online_stake).toBe(1000);
	const snapshot = {
		total_blocks: 120,
		ballast_blocks: 200,
		proposers: { PAGE: 12 },
		start_date: epochRange(61).start.toISOString(),
		end_date: epochRange(61).end.toISOString()
	};
	const old = completedEpoch(snapshot, 61, address, 1400);
	const next = completedEpoch(
		{
			...snapshot,
			start_date: epochRange(62).start.toISOString(),
			end_date: epochRange(62).end.toISOString()
		},
		62,
		address,
		1400
	);
	expect(old.networkBlocks).toBe(160);
	expect(next).toMatchObject({ networkBlocks: 120, estimate: 140 });
	expect(
		mergeRewardRows([next], payments(), now, { balance: 100, online: true }, [
			{ epoch_number: 62, eligible_online_stake: 1000 }
		])[0]
	).toMatchObject({ expected: 12, ratio: 1 });
	expect(() =>
		completedEpoch({ ...snapshot, total_blocks: undefined }, 61, address, 1400)
	).toThrow();
});
it('treats an empty proposers array as an epoch with no proposed blocks', () => {
	const snapshot = {
		total_blocks: 120,
		proposers: [] as unknown,
		start_date: epochRange(62).start.toISOString(),
		end_date: epochRange(62).end.toISOString()
	};
	expect(completedEpoch(snapshot, 62, address, 1400)).toMatchObject({
		blocks: 0,
		networkBlocks: 120
	});
	expect(() => completedEpoch({ ...snapshot, proposers: [5] }, 62, address, 1400)).toThrow();
	expect(() => completedEpoch({ ...snapshot, proposers: null }, 62, address, 1400)).toThrow();
});
it('uses live counts and suppresses early projections', () => {
	const raw = {
		num_blocks: 120,
		num_blocks_ballast: 200,
		max_timestamp: new Date(epochRange(62).start.getTime() + 3.5 * 86400000).toISOString(),
		data: [{ proposer: address, block_count: 12 }]
	};
	const live = liveEpoch(raw, 62, address, 1400);
	expect(live).toMatchObject({ blocks: 12, networkBlocks: 120, current: true });
	const result = mergeRewardRows(
		[live],
		payments(),
		now,
		{ balance: 1000, online: true },
		[{ epoch_number: 62, eligible_online_stake: 1000 }],
		1000
	)[0];
	expect(result.estimate).toBe(70);
	expect(result.status).toBe('In progress');
	expect(
		mergeRewardRows(
			[live],
			payments(),
			now,
			{ balance: 1, online: true },
			[{ epoch_number: 62, eligible_online_stake: 1000 }],
			1000
		)[0].estimate
	).toBeNull();
});
it('uses only the existing payout endpoint, senders and receiver and fails HTTP errors', async () => {
	const fetcher = vi.fn<(url: string) => Promise<Response>>(async () =>
		Response.json({ data: [tx()] })
	);
	vi.stubGlobal('fetch', fetcher);
	expect(await loadPayouts(address, true)).toMatchObject({
		complete: true,
		payments: [{ amount: 2 }]
	});
	const url = new URL(String(fetcher.mock.calls[0][0]), 'https://example.test');
	expect(url.pathname).toBe('/api/mimir');
	expect(Object.fromEntries(url.searchParams)).toEqual({
		action: 'get_account_transactions_multi',
		from_addresses: `{${REWARDS_ADDRESSES.join(',')}}`,
		to_address: address
	});
	vi.stubGlobal('fetch', async () => Response.json({ error: 'failed' }, { status: 500 }));
	await expect(loadPayouts(address)).rejects.toThrow();
});
it('loads completed snapshots and current live rows rather than the lagging snapshot', async () => {
	vi.mocked(dataTable.fetchDateRanges).mockResolvedValue([
		{ epoch: 62, id: 'completed', desc: '' },
		{ epoch: 63, id: 'live', desc: '' }
	]);
	vi.mocked(dataTable.fetchData).mockResolvedValue({
		num_blocks: 120,
		max_timestamp: new Date(epochRange(63).start.getTime() + 86400000).toISOString(),
		data: [{ proposer: address, block_count: 42 }]
	});
	vi.stubGlobal('fetch', async () =>
		Response.json({
			snapshots: [62, 63].map((e) => ({
				start_date: epochRange(e).start.toISOString(),
				end_date: epochRange(e).end.toISOString(),
				total_blocks: 120,
				proposers: { PAGE: 12 }
			}))
		})
	);
	const result = await loadRewardEpochs(address, true);
	expect(result.map((e) => e.blocks)).toEqual([12, 42]);
	expect(dataTable.fetchData).toHaveBeenCalledWith('live', true);
});
it('loads every completed epoch when one snapshot has an empty proposers array', async () => {
	vi.mocked(dataTable.fetchDateRanges).mockResolvedValue([
		{ epoch: 62, id: 'first', desc: '' },
		{ epoch: 63, id: 'second', desc: '' },
		{ epoch: 64, id: 'live', desc: '' }
	]);
	vi.mocked(dataTable.fetchData).mockResolvedValue({
		num_blocks: 120,
		max_timestamp: new Date(epochRange(64).start.getTime() + 86400000).toISOString(),
		data: [{ proposer: address, block_count: 42 }]
	});
	vi.stubGlobal('fetch', async () =>
		Response.json({
			snapshots: [62, 63].map((e) => ({
				start_date: epochRange(e).start.toISOString(),
				end_date: epochRange(e).end.toISOString(),
				total_blocks: 120,
				proposers: e === 62 ? [] : { PAGE: 12 }
			}))
		})
	);
	const result = await loadRewardEpochs(address, true);
	expect(result.map((e) => [e.epoch, e.blocks])).toEqual([
		[62, 0],
		[63, 12],
		[64, 42]
	]);
});
it('keeps a completed epoch with no snapshot as a missing row in order', async () => {
	vi.mocked(dataTable.fetchDateRanges).mockResolvedValue([
		{ epoch: 62, id: 'first', desc: '' },
		{ epoch: 63, id: 'second', desc: '' },
		{ epoch: 64, id: 'third', desc: '' },
		{ epoch: 65, id: 'live', desc: '' }
	]);
	vi.mocked(dataTable.fetchData).mockResolvedValue({
		num_blocks: 120,
		max_timestamp: new Date(epochRange(65).start.getTime() + 86400000).toISOString(),
		data: [{ proposer: address, block_count: 42 }]
	});
	vi.stubGlobal('fetch', async () =>
		Response.json({
			snapshots: [62, 64].map((e) => ({
				start_date: epochRange(e).start.toISOString(),
				end_date: epochRange(e).end.toISOString(),
				total_blocks: 120,
				proposers: { PAGE: 12 }
			}))
		})
	);
	const result = await loadRewardEpochs(address, true);
	expect(result.map((e) => e.epoch)).toEqual([62, 63, 64, 65]);
	expect(result[1]).toEqual({
		epoch: 63,
		blocks: 0,
		networkBlocks: 0,
		estimate: null,
		current: false,
		missing: true
	});
	expect(result[0].missing).toBeUndefined();
	expect(result[2].missing).toBeUndefined();
	expect(result[3]).toMatchObject({ current: true, blocks: 42 });
});
const missingRow: RewardEpoch = {
	epoch: 62,
	blocks: 0,
	networkBlocks: 0,
	estimate: null,
	current: false,
	missing: true
};
it('matches a following-week payment to a missing epoch without an expectation', () => {
	const [row] = mergeRewardRows(
		[missingRow],
		payments(tx('paid', 3_000_000)),
		now,
		{ balance: 1000, online: true },
		[{ epoch_number: 62, eligible_online_stake: 1000 }]
	);
	expect(row).toMatchObject({
		status: 'Paid',
		tone: 'ok',
		actual: 3,
		expected: null,
		ratio: null,
		estimate: null,
		tooEarly: false,
		explanation: ''
	});
	expect(row.payments.map((p) => p.txid)).toEqual(['paid']);
});
it('shows a missing epoch with no matched payment as not yet available', () => {
	const [row] = rows(payments(), [missingRow]);
	expect(row).toMatchObject({
		status: null,
		tone: 'neutral',
		payoutText: 'Not yet available',
		actual: null,
		expected: null,
		ratio: null,
		estimate: null,
		explanation: ''
	});
	expect(rows({ state: 'loading' }, [missingRow])[0].payoutText).toBe('Loading epoch rewards');
});
it('names missing epochs ascending in one message', () => {
	const at = (n: number): RewardEpoch => ({ ...missingRow, epoch: n });
	expect(missingEpochsMessage([epoch])).toBeNull();
	expect(missingEpochsMessage([])).toBeNull();
	expect(missingEpochsMessage([epoch, at(105)])).toBe(
		'Reward history incomplete: epoch 105 is not yet available.'
	);
	expect(missingEpochsMessage([at(106), at(105)])).toBe(
		'Reward history incomplete: epochs 105 and 106 are not yet available.'
	);
	expect(missingEpochsMessage([at(105), epoch, at(101), at(102)])).toBe(
		'Reward history incomplete: epochs 101, 102 and 105 are not yet available.'
	);
});
it('discards late address and retry completions and keeps stale data only for the same source and address', async () => {
	const first = Promise.withResolvers<number>();
	const second = Promise.withResolvers<number>();
	const publish = vi.fn();
	const reader = vi
		.fn()
		.mockReturnValueOnce(first.promise)
		.mockResolvedValueOnce(2)
		.mockReturnValueOnce(second.promise)
		.mockRejectedValueOnce(new Error('offline'));
	const source = createReadSource(reader, publish);
	const a = source.load('A');
	await source.load('B');
	first.resolve(1);
	await a;
	expect(publish.mock.lastCall?.[0]).toMatchObject({ state: 'ready', value: 2 });
	const oldRetry = source.load('B', true);
	await source.load('B', true);
	second.resolve(3);
	await oldRetry;
	expect(publish.mock.lastCall?.[0]).toMatchObject({ state: 'stale', value: 2, error: 'offline' });
	const pending = source.load('C');
	expect(publish.mock.lastCall?.[0]).toEqual({ state: 'loading' });
	await pending;
	source.dispose();
});
it('bounds unabortable reads to fifteen seconds and discards disposed work', async () => {
	vi.useFakeTimers();
	const publish = vi.fn();
	const source = createReadSource(() => new Promise<number>(() => {}), publish);
	const pending = source.load(address);
	await vi.advanceTimersByTimeAsync(15000);
	await pending;
	expect(publish.mock.lastCall?.[0]).toMatchObject({ state: 'error' });
	const late = source.load(address);
	source.dispose();
	const count = publish.mock.calls.length;
	await vi.advanceTimersByTimeAsync(15000);
	await late;
	expect(publish).toHaveBeenCalledTimes(count);
});

it('withholds current expected blocks and projections if current eligible supply fails', () => {
	const raw = {
		num_blocks: 120,
		max_timestamp: new Date(epochRange(62).start.getTime() + 3.5 * 86400000).toISOString(),
		data: [{ proposer: address, block_count: 12 }]
	};
	const live = liveEpoch(raw, 62, address, 1400);
	const result = mergeRewardRows([live], payments(), now, { balance: 1000, online: true }, [
		{ epoch_number: 62, eligible_online_stake: 1000 }
	])[0];
	expect(result.expected).toBeNull();
	expect(result.estimate).toBeNull();
});
