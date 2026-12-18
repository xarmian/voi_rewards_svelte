import { expect, test, vi } from 'vitest';
import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import { readable } from 'svelte/store';
import type { ChainStatus } from '$lib/stores/chainStatus';
import { loadHome, type HomeData } from '$lib/server/home';
import { ALGOD_SERVER } from '$lib/utils/algodServer';
import Layout from '../../routes/(site)/+layout.svelte';
import Page from '../../routes/(site)/+page.svelte';

// With weekly rewards ended, no epoch surface is left on the home page or in the header.
const homeData: HomeData = {
	page: 'dashboard',
	chrome: 'hero',
	markets: Promise.resolve({
		state: 'ready',
		value: { rows: [], volume24h: null, liquidity: null, asOf: '2026-10-25T02:38:45Z' }
	}),
	onlineStake: Promise.resolve({ state: 'ready', value: 725200000 }),
	price: Promise.resolve({
		state: 'ready',
		value: { price: 0.000127, change24h: -1.01, mcap: 265986 }
	}),
	onlineCount: Promise.resolve({ state: 'ready', value: 152 })
};
const { live, ready } = vi.hoisted(() => {
	const minute = 60_000;
	const live: ChainStatus = {
		round: 5,
		lastRoundAt: 10 * minute,
		lastChangeAt: 10 * minute,
		error: false,
		checkedAt: 10 * minute,
		startedAt: 0
	};
	const ready = { chrome: 'hero', headline: { state: 'ready', value: { epoch: 104 } } };
	return { live, ready };
});
vi.mock('$lib/stores/chainStatus', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/stores/chainStatus')>()),
	chainStatus: readable(live)
}));
vi.mock('$app/state', () => ({
	page: { url: new URL('https://example.com/'), data: ready }
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn() }));

test('the home layout passes no epoch to the header badge', () => {
	const children = createRawSnippet(() => ({ render: () => '<p>Page content</p>' }));
	const html = render(Layout, { props: { children } }).body;
	expect(html).toContain('Block 5 live');
	expect(html).not.toContain('Epoch');
});

test('the home load skips every epoch read and returns no epoch fields', async () => {
	const legacyHost = 'api.voirewards.com';
	const fetcher = vi.fn<typeof fetch>(async (input) => {
		const url = String(input);
		if (url.includes('/api/markets'))
			return Response.json({
				aggregates: { weightedAveragePrice: 0.000127 },
				marketData: [{ price_change_percentage_24h: -1 }]
			});
		if (url.includes('/api/mimir')) return Response.json({ data: 152 });
		if (url.endsWith('/v2/ledger/supply')) return Response.json({ 'online-money': 725200000e6 });
		return Response.json({ max_timestamp: '2026-10-25T02:38:00Z' });
	});
	const data = await loadHome(
		new URL('https://voirewards.com/?epoch=103'),
		fetcher,
		new Date('2026-10-25T02:38:00Z')
	);
	const urls = fetcher.mock.calls.map(([url]) => String(url));
	expect(urls.some((url) => url.includes(`//${legacyHost}/`))).toBe(false);
	expect(urls).toEqual([
		`${ALGOD_SERVER}/v2/ledger/supply`,
		'/api/markets?token=VOI',
		'/api/mimir?action=get_online_account_count'
	]);
	expect(Object.keys(data)).toEqual([
		'page',
		'chrome',
		'markets',
		'onlineStake',
		'price',
		'onlineCount'
	]);
	for (const key of [
		'headline',
		'rewards',
		'aprHistory',
		'currentStake',
		'currentEpoch',
		'rewardsEpoch'
	])
		expect(data).not.toHaveProperty(key);
	expect(await data.onlineCount).toEqual({ state: 'ready', value: 152 });
});

test('the home page shows the non-epoch tiles and cards, with no empty slot left behind', () => {
	const html = render(Page, { props: { data: homeData } }).body.replace(/<!--[\s\S]*?-->/g, '');
	expect(html.match(/<h1\b/g)).toHaveLength(1);
	expect(html).toContain('role="search"');
	for (const text of ['Online stake', 'Online accounts', 'VOI price']) expect(html).toContain(text);
	for (const text of [
		'Staking APR',
		'APR by epoch',
		'Staking currently earns',
		"Who's earning",
		'Blocks this epoch',
		'Earning accounts',
		'Epoch'
	])
		expect(html).not.toContain(text);
	expect(html).toContain('Real-time APR');
	const spans = [...html.matchAll(/class="grid min-w-0 md:col-span-(\d) lg:col-span-(\d+)"/g)];
	expect(spans.map(([, md, lg]) => [Number(md), Number(lg)])).toEqual([
		[1, 3],
		[1, 3],
		[1, 3],
		[1, 3]
	]);
	expect(html).not.toMatch(/<section\b[^>]*>\s*<\/section>/);
	expect(html).not.toMatch(/<(div|section)\b[^>]*\bp-card\b[^>]*>\s*<\/\1>/);
	// No hero card is left in the overlap row.
	expect(html).not.toContain('p-card shadow-card on-hero');
	expect(html).toContain('Real-time block rewards');
	expect(html).toContain('Latest blocks');
	expect(html.indexOf('Real-time block rewards')).toBeLessThan(html.indexOf('Latest blocks'));
});

test('the design gallery leaves out the epoch stepper', async () => {
	const { default: Gallery } = await import('../../routes/ds/+page.svelte');
	const html = render(Gallery).body;
	expect(html).toContain('id="gallery-card"');
	expect(html).not.toContain('gallery-epoch-stepper');
	expect(html).not.toContain('gallery-epoch-current');
});
