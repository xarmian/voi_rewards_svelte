import type { MarketSnapshot } from './handler.ts';

export interface PoolAggregateLike {
	latest_round: number | null;
	latest_poolbal_a: number | null;
	latest_poolbal_b: number | null;
	sides: {
		base_token_id: number;
		quote_token_id: number;
		volume_base_24h: number;
		volume_quote_24h: number;
	}[];
}

export function humbleSnapshot(
	catalog: { token_a_id: number; token_b_id: number },
	agg: PoolAggregateLike,
	historicalPrice: number | null
): MarketSnapshot | null {
	const ausdc = 395614;
	if (agg.latest_round === null) return null;
	const aIsUsd = catalog.token_a_id === ausdc;
	const bIsUsd = catalog.token_b_id === ausdc;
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
	const price = usd / voi;
	if (!Number.isFinite(price) || price <= 0) return null;
	const volume = agg.sides.reduce(
		(sum, side) =>
			sum +
			(side.base_token_id === ausdc ? side.volume_base_24h : 0) +
			(side.quote_token_id === ausdc ? side.volume_quote_24h : 0),
		0
	);
	const change =
		historicalPrice !== null && historicalPrice !== 0 ? price - historicalPrice : undefined;
	return {
		trading_pair_id: 2,
		price,
		tvl: 2 * usd,
		// No volume is stored as null, not 0: a volume-weighted price formula turns a 0-volume
		// row into a 0 price, while every formula skips a null.
		volume_24h: volume > 0 ? volume : null,
		price_change_24h: change,
		price_change_percentage_24h:
			change !== undefined ? (change / historicalPrice!) * 100 : undefined
	};
}
