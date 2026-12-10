import { afterEach, expect, it, vi } from 'vitest';
import { REWARDS_ADDRESSES } from '$lib/chain/rewardSenders';
import { cumulativePayouts, loadPayouts, recordedPayouts, validatePayouts } from './rewards';
import { createReadSource } from '$lib/wallet/read';
const address = 'PAGE';
const tx = (txid = 'one', amount = 2_000_000, timestamp = '2024-12-11T00:00:00.000Z') => ({
	txid,
	amount,
	tx_timestamp: timestamp
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});
it('keeps recorded zero payments as a zero line', () => {
	expect(cumulativePayouts(validatePayouts([tx('zero', 0)]))).toEqual([
		expect.objectContaining({ amount: 0, running: 0 })
	]);
});
it('deduplicates and sums payments in time order', () => {
	const payout = validatePayouts([
		tx(),
		tx(),
		tx('two', 3_000_000),
		tx('later', 4_000_000, '2024-12-18T00:00:00.000Z'),
		tx('earlier', 1_000_000, '2024-12-04T00:00:00.000Z')
	]);
	expect(payout.complete).toBe(true);
	expect(payout.payments.map((p) => p.txid)).toEqual(['earlier', 'one', 'two', 'later']);
	expect(recordedPayouts(payout).map((p) => p.running)).toEqual([1, 3, 6, 10]);
	expect(cumulativePayouts(payout).at(-1)?.running).toBe(10);
});
it('incomplete or malformed payments never establish a complete line', () => {
	for (const bad of [tx('', 1), tx('bad', -1), tx('bad', 0.5), tx('bad', 1, 'invalid'), null]) {
		const result = validatePayouts([tx(), bad]);
		expect(result.complete).toBe(false);
		expect(cumulativePayouts(result)).toEqual([]);
		expect(recordedPayouts(result)).toHaveLength(1);
		expect(result.payments).toHaveLength(1);
	}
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
