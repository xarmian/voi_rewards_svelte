import { afterEach, expect, it, vi } from 'vitest';
// The page with its past weekly rewards beside the network charts. More network cases live in
// network.test.ts.
import { render } from 'svelte/server';
import { derived, get } from 'svelte/store';
import { readFileSync } from 'node:fs';
import Page from './+page.svelte';
import { createNetwork } from '$lib/network/model';
import { pastEpochAnalytics } from '$lib/epochRewards/client';
import epochs from '$lib/network/fixtures/epochs.json';
import prices from '$lib/network/fixtures/price-history-7d.json';
import transactions from '$lib/network/fixtures/tx-counts-day-30.json';
import { loadNetworkBlockRewardsDaily, type NetworkBlockRewardDay } from '$lib/wallet/blockRewards';
import type { Source } from '$lib/wallet/read';

const plots = vi.hoisted(() => ({
	points: [] as { x: unknown; y: number }[][],
	scales: [] as (string | undefined)[]
}));
vi.mock('$lib/network/model', async (original) => {
	const actual = await original<typeof import('$lib/network/model')>();
	return { ...actual, createNetwork: vi.fn(actual.createNetwork) };
});
vi.mock('$lib/epochRewards/client', async (original) => {
	const actual = await original<typeof import('$lib/epochRewards/client')>();
	return { ...actual, pastEpochAnalytics: vi.fn(actual.pastEpochAnalytics) };
});
vi.mock('$lib/ds/charts/LineChart.svelte', async (original) => {
	const actual = await original<typeof import('$lib/ds/charts/LineChart.svelte')>();
	return {
		default: (...args: Parameters<typeof actual.default>) => {
			plots.points.push(args[1].points);
			return actual.default(...args);
		}
	};
});
vi.mock('$lib/ds/charts/scales', async (original) => {
	const actual = await original<typeof import('$lib/ds/charts/scales')>();
	return {
		...actual,
		makeY: (...args: Parameters<typeof actual.makeY>) => {
			plots.scales.push(args[2]);
			return actual.makeY(...args);
		}
	};
});

const blockRead = vi.hoisted(() => ({
	result: null as Source<unknown> | null,
	loads: [] as [string, boolean | undefined][]
}));
vi.mock('$lib/wallet/blockRewards', async (original) => ({
	...(await original<typeof import('$lib/wallet/blockRewards')>()),
	loadNetworkBlockRewardsDaily: vi.fn()
}));
vi.mock('$lib/wallet/read', async (original) => {
	const actual = await original<typeof import('$lib/wallet/read')>();
	return {
		...actual,
		createReadSource: <T>(
			read: (address: string, force: boolean) => Promise<T>,
			publish: (result: Source<T>) => void
		) => {
			if (!blockRead.result) return actual.createReadSource(read, publish);
			publish(blockRead.result as Source<T>);
			return {
				load: async (key: string, force?: boolean) => {
					blockRead.loads.push([key, force]);
				},
				dispose: () => {}
			};
		}
	};
});

const BLOCK_TITLE = 'Real-time block rewards by day';
const blockDay = (
	day: string,
	over: Partial<NetworkBlockRewardDay> = {}
): NetworkBlockRewardDay => ({
	day,
	blocks: 30_000,
	rewardedBlocks: 1_234,
	amount: 2_500_000_000,
	feesCollected: 0,
	lastRound: null,
	...over
});
const blockDays = [
	blockDay('2026-11-04', { blocks: 0, rewardedBlocks: 0, amount: 0 }),
	blockDay('2026-11-05'),
	blockDay('2026-11-06', { amount: 1_000_000_000 })
];
const visible = (html: string) =>
	html
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

const now = Date.parse('2026-11-06T12:00:00Z');
function setup(overrides: { price?: unknown; tx?: unknown; fail?: string } = {}) {
	const fetcher = vi.fn<typeof fetch>(async (url) => {
		const path = String(url);
		if (overrides.fail && path.includes(overrides.fail))
			return new Response('Unavailable', { status: 503 });
		if (path === '/data/epoch-history.json') return Response.json(epochs);
		if (path === '/api/price-history?period=7d') return Response.json(overrides.price ?? prices);
		if (path.startsWith('/api/mimir?action=get_tx_counts'))
			return Response.json(overrides.tx ?? transactions);
		throw new Error(`Unexpected request ${path}`);
	});
	// The page's two models on one fetcher, read as one: the past rewards read starts first, as on
	// the page.
	const network = createNetwork({ fetch: fetcher, now: () => now });
	const epochModel = pastEpochAnalytics({ fetch: fetcher, now: () => now });
	const model = {
		network,
		epochModel,
		subscribe: derived([network, epochModel], ([n, e]) => ({ ...n, epochs: e.epochs })).subscribe,
		load: () => Promise.all([epochModel.load(), network.load()])
	};
	return { model, fetcher };
}
function section(html: string, title: string) {
	return (
		[...html.matchAll(/<section\b[^>]*>[\s\S]*?<\/section>/g)]
			.map((m) => m[0])
			.find((s) => s.includes(`>${title}</h2>`)) ?? ''
	);
}
const htmlFor = (model: ReturnType<typeof setup>['model']) => {
	vi.mocked(createNetwork).mockReturnValueOnce(model.network);
	vi.mocked(pastEpochAnalytics).mockReturnValueOnce(model.epochModel);
	return render(Page).body.replace(/<!--[\s\S]*?-->/g, '');
};

afterEach(() => {
	blockRead.result = null;
	blockRead.loads = [];
	vi.mocked(loadNetworkBlockRewardsDaily).mockClear();
	plots.points = [];
	plots.scales = [];
	vi.restoreAllMocks();
});

it('renders the six sections in reading order with no Relays element', async () => {
	const { model, fetcher } = setup();
	await model.load();
	const html = htmlFor(model);
	expect(html).not.toMatch(/relays/i);
	expect(fetcher.mock.calls.map(([url]) => String(url))).not.toContainEqual(
		expect.stringContaining('online-stake')
	);
	expect(html).not.toContain('>Online stake<');
	const titles = [...html.matchAll(/<h2\b[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1]);
	expect(titles).toEqual([
		'Past weekly rewards',
		'Allocated vs paid · last 4 weeks',
		'Allocated vs paid · all weeks',
		BLOCK_TITLE,
		'VOI price',
		'Transaction activity'
	]);
	expect(html).toContain('Block unavailable');
	expect(html.match(/>View data<\/summary>/g)).toHaveLength(3);
	expect(html).not.toContain('overflow-x-auto');
	expect(html).toContain('Retrieved 2026-11-06 12:00:00 UTC - source update time unavailable');
	expect(html).toContain('in progress');
});

it('links to the top block proposers from the daily block reward chart', async () => {
	const { model } = setup();
	await model.load();
	expect(section(htmlFor(model), BLOCK_TITLE)).toContain('href="/analytics/proposers"');
});

it('keeps the past rewards card ready when the price resource fails', async () => {
	const { model } = setup({ fail: 'price-history' });
	await model.load();
	const html = htmlFor(model);
	expect(get(model).epochs?.status).toBe('ready');
	expect(section(html, 'Past weekly rewards')).toContain('<svg');
	expect(section(html, 'Past weekly rewards')).not.toContain('Retry');
	expect(section(html, 'VOI price')).toContain("Couldn't load VOI price");
	expect(section(html, 'VOI price')).toContain('Retry');
});

it('finishes past rewards loading while another resource remains pending', async () => {
	const { model, fetcher } = setup();
	const fixtureFetch = fetcher.getMockImplementation()!;
	fetcher.mockImplementation((url, init) =>
		String(url).includes('price-history') ? new Promise(() => {}) : fixtureFetch(url, init)
	);
	void model.load();
	for (let i = 0; i < 40; i++) await Promise.resolve();
	const html = htmlFor(model);
	expect(section(html, 'Past weekly rewards')).toContain('<svg');
	expect(section(html, 'VOI price')).toContain('aria-busy="true"');
	expect(section(html, 'VOI price')).toContain('height: 230px');
	expect(section(html, 'VOI price')).not.toMatch(/<td[^>]*>0<\/td>/);
});

it('binds the segmented control to the tested period handler with 44px targets', () => {
	const page = readFileSync(new URL('./+page.svelte', import.meta.url), 'utf8');
	expect(page).toContain('onchange={model.setPeriod}');
	expect(page).toContain('min-height: 44px');
});

it('labels the daily block reward chart without a testing badge or payouts', async () => {
	for (const result of [null, { state: 'ready', value: blockDays, asOf: now }] as const) {
		blockRead.result = result;
		const { model } = setup();
		await model.load();
		const text = visible(section(htmlFor(model), BLOCK_TITLE));
		expect(text).not.toContain('Testing');
		expect(text).not.toMatch(/payout/i);
	}
});
