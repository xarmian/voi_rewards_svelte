import { expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import HomeTop from './HomeTop.svelte';
import type { DashboardData } from '$lib/server/home';
import type { Eligibility } from '$lib/network/eligibility';
import type { Source } from '$lib/wallet/read';

const mocks = vi.hoisted(() => ({ eligibility: { state: 'loading' } as Source<Eligibility> }));
vi.mock('$lib/network/eligibilitySource.svelte', () => ({
	createEligibilitySource: () => ({ source: mocks.eligibility, retry: vi.fn() })
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn() }));
function fixture(pending = false): DashboardData {
	return {
		page: 'dashboard',
		chrome: 'hero',
		markets: Promise.resolve({
			state: 'ready',
			value: { rows: [], volume24h: null, liquidity: null, asOf: '2026-10-25T02:38:45Z' }
		}),
		onlineStake: pending
			? new Promise(() => {})
			: Promise.resolve({ state: 'ready', value: 725200000 }),
		price: pending
			? new Promise(() => {})
			: Promise.resolve({
					state: 'ready',
					value: { price: 0.000127, change24h: -1.01, mcap: 265986 }
				}),
		onlineCount: pending ? new Promise(() => {}) : Promise.resolve({ state: 'ready', value: 152 })
	};
}
it.each([false, true])(
	'SSR renders the real-time APR, three tiles and pending stream placeholders (pending=%s)',
	(pending) => {
		const { body } = render(HomeTop, { props: { data: fixture(pending) } });
		expect(body.match(/<h1\b/g)).toHaveLength(1);
		expect(body).toContain('Real-time APR');
		const tiles = [...body.matchAll(/<div class="grid min-w-0 ([^"]+)"/g)].map(
			([, classes]) => classes
		);
		expect(tiles).toEqual([
			'md:col-span-1 lg:col-span-3',
			'md:col-span-1 lg:col-span-3',
			'md:col-span-1 lg:col-span-3'
		]);
		expect(body).toContain('Online stake');
		expect(body).toContain('Online accounts');
		expect(body).toContain('VOI price');
		expect(body).toContain('aria-busy="true"');
		expect(body).not.toContain('$0');
		expect(body).toContain('role="search"');
		expect(body).not.toContain('>Try<');
		expect(body).not.toMatch(/epoch/i);
	}
);

/** The server render awaits nothing, so settled values stand in for the streamed ones. */
function settled(eligibility: Source<Eligibility>) {
	mocks.eligibility = eligibility;
	const data = {
		...fixture(),
		onlineStake: { state: 'ready', value: 507_200_000 },
		onlineCount: { state: 'ready', value: 169 }
	} as unknown as DashboardData;
	const { body } = render(HomeTop, { props: { data } });
	const html = body.replace(/<!--[\s\S]*?-->/g, '');
	return (label: string) => {
		const tile = [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].find(
			([, , content]) => content.includes(label)
		);
		return {
			href: tile?.[1],
			text: tile?.[2]
				.replace(/<[^>]+>/g, ' ')
				.replace(/\s+/g, ' ')
				.trim()
		};
	};
}
const ready: Source<Eligibility> = {
	state: 'ready',
	asOf: 0,
	value: {
		asOf: '2026-12-10T12:00:00.000Z',
		inBand: 131,
		eligibleInBand: 96,
		onlineStake: 507_200_000_000_000,
		eligibleStake: 305_400_000_000_000,
		eligibleAddresses: new Set()
	}
};

it('links online accounts to the proposers and online stake to the network page', () => {
	const tile = settled(ready);
	expect(tile('Online accounts').href).toBe('/analytics/proposers');
	expect(tile('Online stake').href).toBe('/analytics');
});

it.each<[string, Source<Eligibility>, string, string]>([
	['ready', ready, '305.4M VOI (60%) reward-eligible', '96 reward-eligible'],
	[
		'loading',
		{ state: 'loading' },
		'Checking reward-eligible stake…',
		'Checking reward-eligible accounts…'
	],
	[
		'failed',
		{ state: 'error', error: 'down' },
		'Reward-eligible stake unavailable',
		'Reward-eligible count unavailable'
	]
])('shows both online figures with eligibility %s', (_, eligibility, detail, countDetail) => {
	const tile = settled(eligibility);
	const { text } = tile('Online stake');
	expect(text).toMatch(/507\.2M\s+VOI/);
	expect(text).toContain(detail);
	expect(tile('Online accounts').text).toContain(`169 ${countDetail}`);
});
