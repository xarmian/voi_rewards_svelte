import { expect, it } from 'vitest';
import { priceTile, onlineStakeTile } from './headline';
import { MISSING, usd } from '$lib/ds/format';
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
it('online stake tile shows the current algod value with no trend or link, in ready, stale, loading, error and missing states', () => {
	const ready = onlineStakeTile({ state: 'ready', value: 725_240_000 });
	expect(ready).toEqual({ state: 'ready', value: '725.2M', detail: 'VOI', asOf: undefined });
	expect(ready).not.toHaveProperty('trend');
	expect(ready).not.toHaveProperty('href');
	expect(JSON.stringify(ready)).not.toContain('30-day');
	expect(
		onlineStakeTile({ state: 'stale', value: 725_240_000, asOf: '2026-10-28T00:00:00Z' })
	).toEqual({ state: 'stale', value: '725.2M', detail: 'VOI', asOf: '2026-10-28T00:00:00Z' });
	expect(onlineStakeTile()).toEqual({
		state: 'loading',
		value: MISSING,
		detail: 'VOI',
		asOf: undefined
	});
	expect(onlineStakeTile({ state: 'error', message: 'offline' })).toEqual({
		state: 'error',
		value: MISSING
	});
	expect(onlineStakeTile({ state: 'ready', value: NaN })).toMatchObject({
		state: 'ready',
		value: MISSING,
		detail: 'VOI'
	});
});
