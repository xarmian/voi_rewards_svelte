import { UPSTREAM_TIMEOUT_MS, withDeadline } from '$lib/server/fetchWithTimeout';
import type { PoolAggregate } from '$lib/server/poolAggregates';
import type { MimirClient } from '$lib/tokens/equivalents';

export const HUMBLE_VOI_POOL_ID = 395553;
export const AUSDC_TOKEN_ID = 395614;

type Catalog = { token_a_id: number; token_b_id: number };
type Reserves = Pick<
	PoolAggregate,
	'latest_round' | 'latest_ts' | 'latest_poolbal_a' | 'latest_poolbal_b'
>;
type HumblePrice = { price: number; asOf: string | null };

export function humbleVoiUsd(
	catalog: Catalog | null | undefined,
	agg: Reserves | null | undefined
): HumblePrice | null {
	if (!catalog || !agg || agg.latest_round === null) return null;
	const aIsUsd = catalog.token_a_id === AUSDC_TOKEN_ID;
	const bIsUsd = catalog.token_b_id === AUSDC_TOKEN_ID;
	if (aIsUsd === bIsUsd) return null;
	const usd = aIsUsd ? agg.latest_poolbal_a : agg.latest_poolbal_b;
	const voi = aIsUsd ? agg.latest_poolbal_b : agg.latest_poolbal_a;
	if (
		usd === null ||
		voi === null ||
		!Number.isFinite(usd) ||
		!Number.isFinite(voi) ||
		usd <= 0 ||
		voi <= 0
	)
		return null;
	// Reserve math is duplicated in the edge function because the two runtimes deploy separately.
	const price = usd / voi;
	return Number.isFinite(price) && price > 0 ? { price, asOf: agg.latest_ts } : null;
}

export async function fetchHumbleVoiUsd(client: MimirClient): Promise<HumblePrice | null> {
	try {
		return await withDeadline(async (signal) => {
			const [catalog, aggregates] = await Promise.all([
				client
					.from('pool_catalog')
					.select('token_a_id, token_b_id')
					.eq('pool_id', HUMBLE_VOI_POOL_ID)
					.abortSignal(signal)
					.maybeSingle(),
				client.rpc('get_pool_aggregates', { p_pool_ids: [HUMBLE_VOI_POOL_ID] }).abortSignal(signal)
			]);
			if (catalog.error || aggregates.error) return null;
			const agg = (aggregates.data as PoolAggregate[] | null)?.find(
				(row) => row.pool_id === HUMBLE_VOI_POOL_ID
			);
			return humbleVoiUsd(catalog.data, agg);
		}, UPSTREAM_TIMEOUT_MS);
	} catch {
		return null;
	}
}

// Humble's live reserves ARE the VOI price; the snapshot history (written from the same pool)
// only stands in when they cannot be read. Either way, a non-positive value is never chosen.
export function chooseVoiUsd(
	reference: number | null,
	live: number | null
): { voiUsd: number | null; source: 'history' | 'humble-live' | 'none' } {
	if (live !== null && Number.isFinite(live) && live > 0) {
		return { voiUsd: live, source: 'humble-live' };
	}
	if (reference !== null && Number.isFinite(reference) && reference > 0) {
		return { voiUsd: reference, source: 'history' };
	}
	return { voiUsd: null, source: 'none' };
}
