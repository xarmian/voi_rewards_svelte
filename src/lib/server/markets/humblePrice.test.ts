import { afterEach, describe, expect, it, vi } from 'vitest';
import { chooseVoiUsd, fetchHumbleVoiUsd, humbleVoiUsd } from './humblePrice';
import type { MimirClient } from '$lib/tokens/equivalents';
import { UPSTREAM_TIMEOUT_MS } from '$lib/server/fetchWithTimeout';

const catalog = { token_a_id: 395614, token_b_id: 390001 };
const agg = {
	latest_round: 100,
	latest_ts: '2026-12-04T12:00:00Z',
	latest_poolbal_a: 71.5,
	latest_poolbal_b: 1_000_000
};
afterEach(() => vi.useRealTimers());

describe('humbleVoiUsd', () => {
	it('prices decimal-adjusted reserves with aUSDC on side a', () => {
		expect(humbleVoiUsd(catalog, agg)).toEqual({ price: 7.15e-5, asOf: agg.latest_ts });
	});
	it('prices reversed reserves with native VOI on side a', () => {
		expect(
			humbleVoiUsd(
				{ token_a_id: 0, token_b_id: 395614 },
				{
					...agg,
					latest_poolbal_a: agg.latest_poolbal_b,
					latest_poolbal_b: agg.latest_poolbal_a
				}
			)
		).toEqual({ price: 7.15e-5, asOf: agg.latest_ts });
	});
	it.each([
		{ token_a_id: 0, token_b_id: 390001 },
		{ token_a_id: 395614, token_b_id: 395614 }
	])('rejects missing or duplicate aUSDC: %j', (row) => {
		expect(humbleVoiUsd(row, agg)).toBeNull();
	});
	it.each([0, -1, NaN, Infinity, null])('rejects invalid reserves: %s', (reserve) => {
		expect(humbleVoiUsd(catalog, { ...agg, latest_poolbal_a: reserve })).toBeNull();
		expect(humbleVoiUsd(catalog, { ...agg, latest_poolbal_b: reserve })).toBeNull();
	});
	it('rejects missing data and an aggregate without a latest round', () => {
		expect(humbleVoiUsd(undefined, agg)).toBeNull();
		expect(humbleVoiUsd(catalog, undefined)).toBeNull();
		expect(humbleVoiUsd(catalog, { ...agg, latest_round: null })).toBeNull();
	});
});

describe('chooseVoiUsd', () => {
	// Live Humble reserves are the price; the snapshot history only stands in when they are unreadable.
	it.each([
		[1.2e-7, 7.15e-5, 7.15e-5, 'humble-live'],
		[7e-5, 7.15e-5, 7.15e-5, 'humble-live'],
		[1.5, 1, 1, 'humble-live'],
		[0, 7.15e-5, 7.15e-5, 'humble-live'],
		[null, 7.15e-5, 7.15e-5, 'humble-live'],
		[7e-5, null, 7e-5, 'history'],
		[7e-5, 0, 7e-5, 'history'],
		[7e-5, NaN, 7e-5, 'history'],
		[NaN, Infinity, null, 'none'],
		[null, 0, null, 'none'],
		[0, null, null, 'none']
	])('chooses between history %s and live %s', (reference, live, voiUsd, source) => {
		expect(chooseVoiUsd(reference, live)).toEqual({ voiUsd, source });
	});
});

function client(catalogResult: unknown, aggregateResult: unknown) {
	const query = {
		select: vi.fn(() => query),
		eq: vi.fn(() => query),
		abortSignal: vi.fn(() => query),
		maybeSingle: vi.fn(async () => catalogResult)
	};
	const rpc = vi.fn(() => ({ abortSignal: vi.fn(async () => aggregateResult) }));
	return { from: vi.fn(() => query), rpc, query };
}

describe('fetchHumbleVoiUsd', () => {
	it('reads the pool catalog and aggregate for the same pool', async () => {
		const mock = client({ data: catalog }, { data: [{ ...agg, pool_id: 395553 }] });
		expect(await fetchHumbleVoiUsd(mock as unknown as MimirClient)).toEqual({
			price: 7.15e-5,
			asOf: agg.latest_ts
		});
		expect(mock.from).toHaveBeenCalledWith('pool_catalog');
		expect(mock.query.eq).toHaveBeenCalledWith('pool_id', 395553);
		expect(mock.rpc).toHaveBeenCalledWith('get_pool_aggregates', { p_pool_ids: [395553] });
	});
	it.each(['catalog', 'aggregate'])('returns null on a %s error', async (side) => {
		const mock = client(
			{ data: catalog, error: side === 'catalog' ? new Error('unavailable') : null },
			{
				data: [{ ...agg, pool_id: 395553 }],
				error: side === 'aggregate' ? new Error('unavailable') : null
			}
		);
		expect(await fetchHumbleVoiUsd(mock as unknown as MimirClient)).toBeNull();
	});
	it('returns null on a thrown error', async () => {
		const mock = {
			from: () => {
				throw new Error('unavailable');
			}
		};
		expect(await fetchHumbleVoiUsd(mock as unknown as MimirClient)).toBeNull();
	});
	it('bounds a read even when cancellation is ignored', async () => {
		vi.useFakeTimers();
		const mock = client({ data: catalog }, { data: [] });
		mock.query.maybeSingle.mockImplementation(() => new Promise(() => {}));
		const pending = fetchHumbleVoiUsd(mock as unknown as MimirClient);
		await vi.advanceTimersByTimeAsync(UPSTREAM_TIMEOUT_MS + 1);
		expect(await pending).toBeNull();
	});
});
