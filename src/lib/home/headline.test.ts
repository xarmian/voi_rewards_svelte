import { expect, it } from 'vitest';
import { eligibleCountDetail, priceTile, onlineStakeTile } from './headline';
import { MISSING, usd } from '$lib/ds/format';
import type { Eligibility } from '$lib/network/eligibility';
import type { Source } from '$lib/wallet/read';
it('maps streamed price props and never presents an error as $0', () => {
	const props = priceTile({
		state: 'ready',
		value: { price: 0.000127, change24h: -1.01, mcap: 265986 }
	});
	expect(props).toMatchObject({
		state: 'ready',
		href: '/markets',
		value: usd(0.000127),
		change: { value: -1.01, label: '24h' },
		detail: `24h · mcap ${usd(265986)}`
	});
	expect(priceTile({ state: 'error', message: 'offline' })).toMatchObject({
		state: 'error',
		value: MISSING
	});
});
const eligibility = (onlineStake: number, eligibleStake: number): Source<Eligibility> => ({
	state: 'ready',
	asOf: 0,
	value: {
		asOf: '2026-12-10T12:00:00.000Z',
		inBand: 131,
		eligibleInBand: 96,
		onlineStake,
		eligibleStake,
		eligibleAddresses: new Set()
	}
});
const measured = eligibility(507_200_000_000_000, 305_400_000_000_000);
it('online stake tile links to the network page, in ready, stale, loading, error and missing states', () => {
	const detail = '305.4M VOI (60%) reward-eligible';
	const ready = onlineStakeTile({ state: 'ready', value: 725_240_000 }, measured);
	expect(ready).toEqual({
		state: 'ready',
		value: '725.2M',
		unit: 'VOI',
		detail,
		href: '/analytics',
		asOf: undefined
	});
	expect(ready).not.toHaveProperty('trend');
	expect(
		onlineStakeTile({ state: 'stale', value: 725_240_000, asOf: '2026-10-28T00:00:00Z' }, measured)
	).toMatchObject({ state: 'stale', value: '725.2M', asOf: '2026-10-28T00:00:00Z' });
	expect(onlineStakeTile(undefined, measured)).toMatchObject({ state: 'loading', value: MISSING });
	expect(onlineStakeTile({ state: 'error', message: 'offline' }, measured)).toEqual({
		state: 'error',
		value: MISSING
	});
	expect(onlineStakeTile({ state: 'ready', value: NaN }, measured)).toMatchObject({
		state: 'ready',
		value: MISSING
	});
});
it('keeps the online figure while eligible stake is loading or unavailable', () => {
	const stake = { state: 'ready' as const, value: 507_200_000 };
	expect(onlineStakeTile(stake, { state: 'loading' })).toMatchObject({
		state: 'ready',
		value: '507.2M',
		detail: 'Checking reward-eligible stake…'
	});
	for (const failed of [{ state: 'error' as const, error: 'down' }, eligibility(0, 0)])
		expect(onlineStakeTile(stake, failed)).toMatchObject({
			state: 'ready',
			value: '507.2M',
			detail: 'Reward-eligible stake unavailable'
		});
});
it('takes the eligible percent from its own snapshot, not from the headline figure', () => {
	expect(
		onlineStakeTile({ state: 'ready', value: 1_000_000_000 }, eligibility(200e12, 50e12))
	).toMatchObject({ detail: '50M VOI (25%) reward-eligible' });
});
it('counts reward-eligible accounts, or says why it cannot', () => {
	expect(eligibleCountDetail(measured)).toBe('96 reward-eligible');
	expect(eligibleCountDetail({ state: 'loading' })).toBe('Checking reward-eligible accounts…');
	expect(eligibleCountDetail({ state: 'error', error: 'down' })).toBe(
		'Reward-eligible count unavailable'
	);
});
