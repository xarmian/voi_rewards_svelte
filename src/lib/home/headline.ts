import { comma, compact, MISSING, pct, usd } from '$lib/ds/format';
import type { Eligibility } from '$lib/network/eligibility';
import type { Loaded, Price } from '$lib/server/home';
import type { Source } from '$lib/wallet/read';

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

/** Reward-eligible stake, and its share of the online stake counted in the same snapshot. */
function eligibleStakeDetail({ state, value }: Source<Eligibility>): string {
	if (state === 'loading') return 'Checking reward-eligible stake…';
	if (!value || value.onlineStake <= 0) return 'Reward-eligible stake unavailable';
	const share = (value.eligibleStake / value.onlineStake) * 100;
	return `${compact(value.eligibleStake / 1e6, 1)} VOI (${pct(share, 0)}) reward-eligible`;
}

/**
 * Reward-eligible accounts for the online accounts tile. No percent: the tile's online count comes
 * from a different source than this one.
 */
export function eligibleCountDetail({ state, value }: Source<Eligibility>): string {
	if (state === 'loading') return 'Checking reward-eligible accounts…';
	if (!value) return 'Reward-eligible count unavailable';
	return `${comma(value.eligibleInBand)} reward-eligible`;
}

/**
 * The current online stake in VOI, read from algod's ledger supply, with the reward-eligible part
 * beside it. There is no stake history source, so the tile has no trend; it links to the network
 * page. It loads until the online figure arrives, and the eligible part never holds it back.
 */
export function onlineStakeTile(
	stake: Loaded<number> | undefined,
	eligibility: Source<Eligibility>
) {
	if (stake?.state === 'error') return { state: 'error' as const, value: MISSING };
	const shared = { unit: 'VOI', detail: eligibleStakeDetail(eligibility), href: '/analytics' };
	if (!stake) return { ...shared, state: 'loading' as const, value: MISSING, asOf: undefined };
	return {
		...shared,
		state: stake.state,
		value: Number.isFinite(stake.value) ? compact(stake.value, 1) : MISSING,
		asOf: stake.state === 'stale' ? stake.asOf : undefined
	};
}
