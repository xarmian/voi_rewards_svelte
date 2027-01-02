import { finite } from '$lib/home/headline';
import { marketsSummary, topMarkets, type Markets } from '$lib/home/markets';
import { circulatingMarketCap } from '$lib/markets/derive';
import { ALGOD_SERVER } from '$lib/utils/algodServer';
import { fetchWithTimeout } from './fetchWithTimeout';
import {
	CRITICAL_TIMEOUT_MS,
	STREAM_TIMEOUT_MS,
	failure,
	list,
	ready,
	record,
	type Loaded
} from './loaded';

export { CRITICAL_TIMEOUT_MS, STREAM_TIMEOUT_MS, type Loaded };
export type Price = { price: number; change24h: number | null; mcap: number | null };
export type DashboardData = {
	page: 'dashboard';
	chrome: 'hero';
	onlineStake: Promise<Loaded<number>>;
	markets: Promise<Loaded<Markets>>;
	price: Promise<Loaded<Price>>;
	onlineCount: Promise<Loaded<number>>;
};
export type HomeData = DashboardData;

export async function loadHome(
	url: URL,
	fetcher: typeof fetch,
	now = new Date()
): Promise<HomeData> {
	async function read<T>(
		url: string,
		parse: (value: unknown) => T,
		timeoutMs = CRITICAL_TIMEOUT_MS
	): Promise<Loaded<T>> {
		try {
			let payload: unknown;
			await fetchWithTimeout(url, {
				timeoutMs,
				cache: 'no-store',
				// Keep JSON body consumption inside the same deadline as the upstream read.
				fetch: async (input, init) => {
					const response = await fetcher(input, init);
					if (!response.ok) throw new Error(`HTTP ${response.status}`);
					payload = await response.json();
					return response;
				}
			});
			return ready(parse(payload));
		} catch {
			return failure('Data is temporarily unavailable. Please retry.');
		}
	}
	const onlineStake = read(
		`${ALGOD_SERVER}/v2/ledger/supply`,
		(value) => {
			const money = finite(record(value)['online-money']);
			if (money === null || money <= 0) throw new Error('Missing online stake');
			return money / 1e6;
		},
		STREAM_TIMEOUT_MS
	);
	const marketResponse = read(
		'/api/markets?token=VOI',
		(value) => {
			const data = record(value);
			const supply = finite(
				(data.circulatingSupply as { circulatingSupply?: unknown } | null | undefined)
					?.circulatingSupply
			);
			return {
				marketData: list(data.marketData),
				aggregates: record(data.aggregates),
				// An unknown supply is null, so it hides the market cap and never the price.
				circulatingSupply: supply !== null && supply > 0 ? { circulatingSupply: supply } : null
			};
		},
		STREAM_TIMEOUT_MS
	);
	const markets: DashboardData['markets'] = marketResponse.then((loaded) => {
		if (loaded.state === 'error') return loaded;
		return ready({
			rows: topMarkets(loaded.value),
			...marketsSummary(loaded.value),
			asOf: now.toISOString()
		});
	});
	const price: DashboardData['price'] = marketResponse.then((loaded) => {
		if (loaded.state === 'error') return loaded;
		const { marketData, aggregates, circulatingSupply } = loaded.value;
		const price = finite(aggregates.weightedAveragePrice);
		if (!marketData.length || price === null || price <= 0)
			return failure('No market price available.');
		// Rows are volume-sorted; a Mimir pool row has no change without a 24h price window (TASK-89).
		const withChange = marketData.find(
			(row) =>
				!!row &&
				typeof row === 'object' &&
				finite((row as Record<string, unknown>).price_change_percentage_24h) !== null
		) as Record<string, unknown> | undefined;
		return ready({
			price,
			change24h: finite(withChange?.price_change_percentage_24h),
			mcap: circulatingMarketCap({ symbol: 'VOI' }, price, circulatingSupply)
		});
	});
	const onlineCount = read(
		'/api/mimir?action=get_online_account_count',
		(value) => {
			const data = record(value);
			const count = finite(data.data);
			if (data.error || count === null || count <= 0) throw new Error('Missing online count');
			return count;
		},
		STREAM_TIMEOUT_MS
	);
	// The page payload keeps its key order, so the serialized page is unchanged.
	return {
		page: 'dashboard',
		chrome: 'hero',
		markets,
		onlineStake,
		price,
		onlineCount
	};
}
