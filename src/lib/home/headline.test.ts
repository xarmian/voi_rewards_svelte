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
it('shows the last daily average, draws the history as the trend and waits for it', () => {
	const rows = [
		{ date: '2026-10-27', stake: 750000000 },
		{ date: '2026-10-28', stake: 727610000 }
	];
	expect(onlineStakeTile({ state: 'ready', value: rows })).toMatchObject({
		state: 'ready',
		value: '727.6M',
		trend: [750000000, 727610000],
		detail: 'VOI · 30-day daily avg',
		href: '/analytics',
		asOf: undefined
	});
	expect(onlineStakeTile({ state: 'stale', value: rows, asOf: '2026-10-28T00:00:00Z' })).toEqual({
		state: 'stale',
		value: '727.6M',
		detail: 'VOI · 30-day daily avg',
		trend: [750000000, 727610000],
		href: '/analytics',
		asOf: '2026-10-28T00:00:00Z'
	});
	expect(onlineStakeTile()).toEqual({
		state: 'loading',
		value: MISSING,
		detail: 'VOI',
		trend: [],
		href: '/analytics',
		asOf: undefined
	});
	expect(onlineStakeTile({ state: 'ready', value: [] })).toMatchObject({
		state: 'ready',
		value: MISSING,
		detail: 'VOI',
		trend: []
	});
	expect(onlineStakeTile({ state: 'error', message: 'offline' })).toEqual({
		state: 'error',
		value: MISSING,
		href: '/analytics'
	});
});
