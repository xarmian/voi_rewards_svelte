import { UPSTREAM_TIMEOUT_MS } from '$lib/server/fetchWithTimeout';
import { CACHE_TTL, publicCache } from '$lib/server/httpCache';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { supabasePrivateClient } from '$lib/server/supabase';
import { mimirClient } from '$lib/mimir';
import { crossCheckVoiUsd, fetchHumbleVoiUsd } from '$lib/server/markets/humblePrice';

let cachedPrice = 0;
let cachedSource: ReturnType<typeof crossCheckVoiUsd>['source'] = 'none';
let lastFetched: Date | null = null;
const CACHE_DURATION = 5 * 60 * 1000; // 5 minutes

export const GET: RequestHandler = async () => {
	try {
		// Return cached price if it's still valid
		if (cachedPrice > 0 && lastFetched && Date.now() - lastFetched.getTime() < CACHE_DURATION) {
			return json(
				{
					price: cachedPrice,
					source: cachedSource,
					lastUpdated: lastFetched
				},
				{
					headers: publicCache(
						CACHE_TTL['voi-price'].sMaxAge,
						CACHE_TTL['voi-price'].staleWhileRevalidate
					)
				}
			);
		}

		const [history, live] = await Promise.all([
			(async () => {
				try {
					const { data, error } = await supabasePrivateClient
						.rpc('get_price_history', { p_period: '24h', p_trading_pair_id: null })
						.abortSignal(AbortSignal.timeout(UPSTREAM_TIMEOUT_MS));
					if (error) return null;
					const latest = data?.findLast(
						(point: { value: number | null }) =>
							point.value !== null &&
							Number.isFinite(Number(point.value)) &&
							Number(point.value) > 0
					);
					return latest ? Number(latest.value) : null;
				} catch {
					return null;
				}
			})(),
			fetchHumbleVoiUsd(mimirClient)
		]);
		const checked = crossCheckVoiUsd(history, live?.price ?? null);
		if (checked.voiUsd !== null && checked.voiUsd > 0) {
			cachedPrice = checked.voiUsd;
			cachedSource = checked.source;
			lastFetched = new Date();
			return json(
				{ price: cachedPrice, source: cachedSource, lastUpdated: lastFetched },
				{
					headers: publicCache(
						CACHE_TTL['voi-price'].sMaxAge,
						CACHE_TTL['voi-price'].staleWhileRevalidate
					)
				}
			);
		}

		throw new Error('No price data available');
	} catch (error) {
		console.error('Error fetching VOI price:', error);

		// If we have a cached price, return it even if expired
		if (cachedPrice > 0 && lastFetched) {
			return json({
				price: cachedPrice,
				source: cachedSource,
				lastUpdated: lastFetched,
				isStale: true
			});
		}

		// If all else fails, return 0
		return json({
			price: 0,
			source: 'none',
			lastUpdated: new Date(),
			error: 'Failed to fetch price'
		});
	}
};
