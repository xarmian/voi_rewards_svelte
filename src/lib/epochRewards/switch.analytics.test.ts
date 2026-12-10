import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { expect, test, vi } from 'vitest';
import { render } from 'svelte/server';
import prices from '$lib/network/fixtures/price-history-7d.json';
import transactions from '$lib/network/fixtures/tx-counts-day-30.json';

// With weekly rewards ended, analytics retains fixed history beside the network charts.
vi.mock('$lib/network/model', async (original) => {
	const actual = await original<typeof import('$lib/network/model')>();
	return { ...actual, createNetwork: vi.fn(actual.createNetwork) };
});
vi.mock('$lib/wallet/read', async (original) => {
	const actual = await original<typeof import('$lib/wallet/read')>();
	const day = (date: string) => ({
		day: date,
		blocks: 30_000,
		rewardedBlocks: 1_234,
		amount: 2_500_000_000,
		feesCollected: 0,
		lastRound: null
	});
	return {
		...actual,
		// The daily block rewards card is ready, so every chart shows its data table.
		createReadSource: <T>(
			_: unknown,
			publish: (result: { state: 'ready'; value: T; asOf: number }) => void
		) => {
			// Thirty-one days through Nov 6; the day chart keeps the last 30 of them.
			publish({
				state: 'ready',
				value: [day('2026-10-07'), day('2026-10-08'), day('2026-11-05'), day('2026-11-06')] as T,
				asOf: Date.parse('2026-11-06T12:00:00Z')
			});
			return { load: async () => {}, dispose: () => {} };
		}
	};
});
import { createNetwork } from '$lib/network/model';
import { pastEpochAnalytics } from '$lib/epochRewards/client';
import Page from '../../routes/(site)/analytics/+page.svelte';

const now = Date.parse('2026-11-06T12:00:00Z');
const fetcher = () =>
	vi.fn<typeof fetch>(async (url) => {
		const path = String(url);
		if (path === '/data/epoch-history.json') return Response.json({ final_epoch: 1, epochs: [] });
		if (path === '/api/price-history?period=7d') return Response.json(prices);
		if (path.startsWith('/api/mimir?action=get_tx_counts')) return Response.json(transactions);
		throw new Error(`Unexpected request ${path}`);
	});

test('the page starts the network reads and only the snapshot for epoch history', () => {
	const fetch = fetcher();
	const source = readFileSync(
		new URL('../../routes/(site)/analytics/+page.svelte', import.meta.url),
		'utf8'
	);
	const script = source.split('<script lang="ts">')[1].split('</script>')[0];
	const ast = ts.createSourceFile('page.ts', script, ts.ScriptTarget.Latest, true);
	const wanted = ast.statements.filter(
		(node) =>
			(ts.isVariableStatement(node) &&
				node.declarationList.declarations.some(
					(d) => ts.isIdentifier(d.name) && ['model', 'pastEpochs'].includes(d.name.text)
				)) ||
			(ts.isExpressionStatement(node) && /^onMount\(/.test(node.getText(ast)))
	);
	expect(wanted).toHaveLength(3);
	runInNewContext(wanted.map((node) => ts.transpile(node.getText(ast))).join('\n'), {
		createNetwork: () => createNetwork({ fetch, now: () => now }),
		pastEpochAnalytics: () => pastEpochAnalytics({ fetch, now: () => now }),
		onMount: (start: () => void) => start()
	});
	const urls = fetch.mock.calls.map(([url]) => String(url));
	expect(urls).toHaveLength(3);
	expect(urls).toContain('/data/epoch-history.json');
	expect(urls.filter((url) => url.includes('epoch'))).toEqual(['/data/epoch-history.json']);
});

test('the page reads 31 days of network block rewards once', () => {
	const source = readFileSync(
		new URL('../../routes/(site)/analytics/+page.svelte', import.meta.url),
		'utf8'
	);
	expect(source.match(/loadNetworkBlockRewardsDaily\(/g)).toHaveLength(1);
	expect(source).toContain('const BLOCK_DAYS = 31;');
	expect(source).toContain('loadNetworkBlockRewardsDaily(BLOCK_DAYS, force)');
});

test('the page reads 104 weeks of network block rewards once, through its own source', () => {
	const source = readFileSync(
		new URL('../../routes/(site)/analytics/+page.svelte', import.meta.url),
		'utf8'
	);
	expect(source.match(/loadNetworkBlockRewardsWeekly\(/g)).toHaveLength(1);
	expect(source).toContain('const BLOCK_WEEKS = 104;');
	expect(source).toContain('loadNetworkBlockRewardsWeekly(BLOCK_WEEKS, force)');
	expect(source.match(/createReadSource\(/g)).toHaveLength(2);
});

test('the page shows three network charts and a separate past rewards chart', async () => {
	const fetch = fetcher();
	const model = createNetwork({ fetch, now: () => now });
	await model.load();
	expect(fetch).toHaveBeenCalledTimes(2);
	vi.mocked(createNetwork).mockReturnValueOnce(model);
	const page = render(Page);
	const html = page.body.replace(/<!--[\s\S]*?-->/g, '');
	const titles = [...html.matchAll(/<h2\b[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1]);
	expect(titles).toEqual([
		'Past weekly rewards',
		'Allocated vs paid · last 4 weeks',
		'Allocated vs paid · all weeks',
		'Real-time block rewards by day',
		'VOI price',
		'Transaction activity'
	]);
	expect(html.match(/>View data<\/summary>/g)).toHaveLength(3);
	const shown = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
	expect(shown).not.toMatch(/\bAPR\b/);
	expect(shown).not.toMatch(/stake split/i);
	expect(shown).not.toContain('Follow rewards by epoch');
	// The daily block rewards caption does not describe ongoing weekly rewards.
	expect(shown).toContain('Days before real-time block rewards started show 0.');
	expect(shown).toContain('Past weekly rewards');
	expect(shown).toContain(
		'Real-time block rewards went live in the week of December 9, 2026, and the comparison starts there.'
	);
	expect(shown).not.toContain('falls below the allocation');
	// One 31-day read; the day chart shows only the last 30 UTC days of it.
	expect(html).toContain('over the last 3 UTC days');
	expect(html).toContain('2026-10-08');
	expect(html).not.toContain('2026-10-07');
	expect(page.head).toContain(
		'content="Voi real-time block rewards, VOI price and transaction activity."'
	);
});

test('the snapshot chart shows the fixed final epoch, APR line and public aggregate table', async () => {
	const { default: PastWeeklyRewards } = await import('./analytics/PastWeeklyRewards.svelte');
	const fetch = vi.fn<typeof globalThis.fetch>(async () =>
		Response.json({
			source: 'epoch-detail',
			final_epoch: 110,
			generated_at: '2026-12-09T12:00:00Z',
			epochs: [
				{
					epoch_number: 110,
					epoch_start: '2026-12-02T00:00:00Z',
					epoch_end: '2026-12-08T23:59:59Z',
					reward: 1000000,
					apr: 4.5,
					participating_wallets: 120
				}
			]
		})
	);
	const model = pastEpochAnalytics({ fetch });
	expect(model).not.toBeNull();
	await model!.load();
	expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/data/epoch-history.json']);
	const html = render(PastWeeklyRewards, { props: { model: model! } }).body;
	for (const value of [
		'Past weekly rewards',
		'Weekly epoch rewards ended with epoch 110 (December 2 to 8, 2026). These figures are a fixed record.',
		'Epoch',
		'Start (UTC)',
		'Total reward (VOI)',
		'APR (%)',
		'Accounts rewarded',
		'2026-12-02T00:00:00Z',
		'1000000',
		'4.5',
		'120'
	])
		expect(html).toContain(value);
	expect(html).toContain('<path');
});

test.each([
	['2026-12-09T12:00:00Z', 'Fixed record, snapshot taken 2026-12-09 12:00 UTC · Epochs 1–108'],
	[undefined, 'Fixed record · Epochs 1–108'],
	['invalid', 'Fixed record · Epochs 1–108']
])('the fixed record freshness uses snapshot time %s', async (generated_at, expected) => {
	const { default: PastWeeklyRewards } = await import('./analytics/PastWeeklyRewards.svelte');
	const model = pastEpochAnalytics({
		fetch: async () =>
			Response.json({
				final_epoch: 108,
				generated_at,
				epochs: [
					{ epoch_number: 1, apr: 4 },
					{ epoch_number: 108, apr: 4.5 }
				]
			})
	});
	await model!.load();
	const html = render(PastWeeklyRewards, { props: { model: model! } }).body.replace(
		/<!--[\s\S]*?-->/g,
		''
	);
	const paragraphs = [...html.matchAll(/<p\b[^>]*>([^<]*)<\/p>/g)].map((match) => match[1].trim());
	expect(paragraphs).toContain(expected);
	expect(html).not.toContain('source update time unavailable');
	expect(html).not.toContain('Retrieved');
});
