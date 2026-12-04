import { expect, it, onTestFinished, vi } from 'vitest';
import fixture from '$lib/server/__fixtures__/poolAggregates.json';
const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
const equivalents = vi.hoisted(() => ({ ids: [390001] as number[] }));
vi.mock('$lib/mimir', () => ({ mimirClient: mocks }));
vi.mock('$lib/tokens/equivalents', () => ({
	getTokenEquivalents: async () => ({ ids: equivalents.ids, failed: false })
}));
vi.mock('$lib/server/markets/sources', () => ({
	fetchCrossChainSnapshots: async () => [],
	fetchAlgoAssetId: async () => null
}));
vi.mock('$lib/utils/voi', () => ({ fetchCirculatingSupply: async () => null }));
vi.mock('$lib/utils/vestige', () => ({ fetchVestigeMarketsForAsset: async () => [] }));
import { GET } from './+server';

it('replaces aVOI-level history using the Humble pool already fetched for markets', async () => {
	const asOf = '2026-12-04T12:00:00Z';
	const pool = {
		pool_id: 395553,
		token_a_id: 395614,
		token_b_id: 390001,
		token_a_symbol: 'aUSDC',
		token_b_symbol: 'wVOI',
		token_a_decimals: 6,
		token_b_decimals: 6,
		exchange: 'humble'
	};
	const query = {
		select: () => query,
		abortSignal: () => query,
		or: async () => ({ data: [pool], error: null })
	};
	mocks.from.mockReturnValue(query);
	mocks.rpc.mockReturnValue({
		abortSignal: async () => ({
			data: [
				{
					...fixture.aggregates[0],
					pool_id: 395553,
					latest_round: 100,
					latest_ts: asOf,
					latest_poolbal_a: 71.5,
					latest_poolbal_b: 1_000_000,
					sides: []
				}
			],
			error: null
		})
	});
	const response = await GET({
		url: new URL('https://example.test/api/markets'),
		fetch: vi.fn().mockResolvedValue(Response.json([{ time: asOf, value: 1.2e-7 }]))
	} as never);
	expect(response.status).toBe(200);
	const body = await response.json();
	expect(body.voiUsd).toBe(7.15e-5);
	expect(body).toMatchObject({
		voiUsdSource: 'humble-live',
		voiUsdStatus: 'ok',
		voiUsdAsOf: asOf,
		aggregates: { weightedAveragePrice: 7.15e-5, totalVolume: 0 }
	});
	expect(body.marketData[0].price).toBe(7.15e-5);
	expect(mocks.from).toHaveBeenCalledTimes(1);
	expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('get_pool_aggregates', {
		p_pool_ids: [395553]
	});
});

it('never reports the VOI price as the aggregate price of another token', async () => {
	equivalents.ids = [];
	onTestFinished(() => {
		equivalents.ids = [390001];
	});
	const pool = {
		pool_id: 500,
		token_a_id: 12345,
		token_b_id: 395614,
		token_a_symbol: 'TOK',
		token_b_symbol: 'aUSDC',
		token_a_decimals: 6,
		token_b_decimals: 6,
		exchange: 'humble'
	};
	const query = {
		select: () => query,
		abortSignal: () => query,
		or: async () => ({ data: [pool], error: null })
	};
	mocks.from.mockReturnValue(query);
	mocks.rpc.mockReturnValue({ abortSignal: async () => ({ data: [], error: null }) });
	const response = await GET({
		url: new URL('https://example.test/api/markets?tokenId=12345'),
		fetch: vi
			.fn()
			.mockResolvedValue(Response.json([{ time: new Date().toISOString(), value: 7.15e-5 }]))
	} as never);
	const body = await response.json();
	expect(body.voiUsd).toBe(7.15e-5);
	expect(body.aggregates.totalVolume).toBe(0);
	expect(body.aggregates.weightedAveragePrice).toBe(0);
});
