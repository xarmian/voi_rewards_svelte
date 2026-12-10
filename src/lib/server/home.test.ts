import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { load } from '../../routes/(site)/+page.server';
import { STREAM_TIMEOUT_MS, type HomeData } from './home';
const now = new Date('2026-10-25T02:38:00Z');
function body(url: string) {
	if (url.includes('/api/markets'))
		return {
			aggregates: { weightedAveragePrice: 0.000127, totalVolume: 63.6, totalTvl: 14719.1 },
			marketData: [
				{
					exchange: 'Uniswap',
					pair: 'aVOI/USDC',
					network: 'Base',
					trading_pair_id: 'uni',
					price: 0.000129,
					tvl: 7765,
					price_change_percentage_24h: -1.01,
					market_cap: 265986
				}
			]
		};
	if (url.includes('/api/mimir')) return { data: 152 };
	if (url.includes('online-stake-history'))
		return [{ date: '2026-10-25', avg_online_stake: 725200000e6 }];
	return {};
}
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
const run = (host = 'voirewards.com') => load({ fetch: fetcher, url: new URL(`https://${host}/`) });
function page(data: HomeData) {
	if (data.page !== 'dashboard') throw new Error('Expected dashboard');
	return data;
}
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(now);
	fetcher = vi.fn<typeof fetch>(async (input) => Response.json(body(String(input))));
	vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});
it('returns the dashboard shape for the quests host without a special case', async () => {
	const result = page(await run('quests.voirewards.com'));
	expect(result).toMatchObject({ page: 'dashboard', chrome: 'hero' });
	expect(fetcher).toHaveBeenCalled();
});
describe('the home streams', () => {
	it('streams stake history that takes 6s (past the 5s stream deadline) with the same filtered 30-day VOI series', async () => {
		const history = [
			{ date: '2026-10-25', avg_online_stake: 725200000e6 },
			{ date: '2026-09-25', avg_online_stake: 800000000e6 },
			{ date: '2026-09-26', avg_online_stake: 750000000e6 },
			{ date: '2026-10-26', avg_online_stake: 700000000e6 },
			{ date: '2026-10-24', avg_online_stake: 'invalid' }
		];
		fetcher.mockImplementation((input) =>
			String(input).includes('online-stake-history')
				? new Promise((resolve) => {
						setTimeout(() => resolve(Response.json(history)), 6000);
					})
				: Promise.resolve(Response.json(body(String(input))))
		);
		const loaded = vi.fn();
		const pending = run().then((result) => {
			loaded();
			return result;
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(loaded).toHaveBeenCalledOnce();
		const result = page(await pending);
		await vi.advanceTimersByTimeAsync(6000);
		expect(await result.onlineStake).toEqual({
			state: 'ready',
			value: [
				{ date: '2026-09-26', stake: 750000000 },
				{ date: '2026-10-25', stake: 725200000 }
			]
		});
	});
	it.each([0, null, NaN])('rejects invalid price and online count %s', async (value) => {
		fetcher.mockImplementation(async (input) =>
			Response.json(
				String(input).includes('/api/mimir')
					? { data: value }
					: String(input).includes('/api/markets')
						? { aggregates: { weightedAveragePrice: value } }
						: body(String(input))
			)
		);
		const result = page(await run());
		expect((await result.onlineCount).state).toBe('error');
		expect((await result.price).state).toBe('error');
	});
	it('one markets request feeds both independent streams', async () => {
		const result = page(await run());
		expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/api/markets'))).toHaveLength(
			1
		);
		expect((await result.price).state).toBe('ready');
		expect(await result.markets).toMatchObject({
			state: 'ready',
			value: {
				rows: [{ exchange: 'Uniswap', price: 0.000129, tvl: 7765 }],
				volume24h: 63.6,
				liquidity: 14719.1
			}
		});
	});
	it('the 24h change comes from the highest-volume row that has one (TASK-89)', async () => {
		// A Mimir pool row has a null change when its pool has no 24h price window.
		fetcher.mockImplementation(async (input) => {
			const url = String(input);
			if (!url.includes('/api/markets')) return Response.json(body(url));
			const markets = body(url) as { marketData: Record<string, unknown>[] };
			const noWindow = {
				...markets.marketData[0],
				trading_pair_id: 'pool',
				price_change_percentage_24h: null
			};
			return Response.json({ ...markets, marketData: [noWindow, ...markets.marketData] });
		});
		const result = page(await run());
		expect(await result.price).toMatchObject({ state: 'ready', value: { change24h: -1.01 } });
	});
	it('an unresponsive markets request does not hold the critical load and resolves both streams to error', async () => {
		fetcher.mockImplementation(async (input) =>
			String(input).includes('/api/markets')
				? new Promise(() => {})
				: Response.json(body(String(input)))
		);
		const pending = run();
		await vi.advanceTimersByTimeAsync(0);
		const result = page(await pending);
		await vi.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS);
		expect(await result.markets).toMatchObject({ state: 'error' });
		expect(await result.price).toMatchObject({ state: 'error' });
	});
	it('empty pools yield empty markets with missing aggregates and no price', async () => {
		fetcher.mockImplementation(async (input) =>
			Response.json(
				String(input).includes('/api/markets')
					? { marketData: [], aggregates: { totalVolume: 0, totalTvl: 0, weightedAveragePrice: 0 } }
					: body(String(input))
			)
		);
		const result = page(await run());
		expect(await result.markets).toMatchObject({
			state: 'ready',
			value: { rows: [], volume24h: null, liquidity: null }
		});
		expect((await result.price).state).toBe('error');
	});
});
