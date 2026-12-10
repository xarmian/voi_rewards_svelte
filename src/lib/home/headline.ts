import { compact, MISSING, usd } from '$lib/ds/format';
import type { Loaded, Price } from '$lib/server/home';

export function finite(value: unknown): number | null {
	if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
}

export function priceTile(loaded: Loaded<Price>) {
	if (loaded.state === 'error')
		return { state: 'error' as const, value: MISSING, href: '/markets' };
	const { price, change24h, mcap } = loaded.value;
	return {
		state: loaded.state,
		value: usd(price),
		href: '/markets',
		change:
			change24h !== null && Number.isFinite(change24h)
				? { value: change24h, label: '24h' }
				: undefined,
		detail: `24h · mcap ${usd(mcap)}`,
		asOf: loaded.state === 'stale' ? loaded.asOf : undefined
	};
}

/**
 * The current online stake in VOI, read from algod's ledger supply. There is no stake
 * history source, so the tile has no trend and no link. It loads until the value arrives.
 */
export function onlineStakeTile(stake?: Loaded<number>) {
	if (stake?.state === 'error') return { state: 'error' as const, value: MISSING };
	if (!stake) return { state: 'loading' as const, value: MISSING, detail: 'VOI', asOf: undefined };
	return {
		state: stake.state,
		value: Number.isFinite(stake.value) ? compact(stake.value, 1) : MISSING,
		detail: 'VOI',
		asOf: stake.state === 'stale' ? stake.asOf : undefined
	};
}
