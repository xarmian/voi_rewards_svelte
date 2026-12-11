import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import { MISSING } from '$lib/ds/format';
import type { NetworkBlockRewardWeek } from '$lib/wallet/blockRewards';
import type { Source } from '$lib/wallet/read';
import { epochRange } from '../calendar';
import { allWeeks, allWeeksTable, paidPoints, rowEpoch } from './allWeeks';
import AllWeeksChart from './AllWeeksChart.svelte';
import { epochSeries } from './series';

const plots = vi.hoisted(
	() => [] as { points: { x: number; y: number }[]; tone?: string; area?: boolean }[]
);
vi.mock('$lib/ds/charts/LineChart.svelte', async (original) => {
	const actual = await original<typeof import('$lib/ds/charts/LineChart.svelte')>();
	return {
		default: (...args: Parameters<typeof actual.default>) => {
			const { points, tone, area } = args[1];
			plots.push({ points: points as { x: number; y: number }[], tone, area });
			return actual.default(...args);
		}
	};
});
afterEach(() => void (plots.length = 0));

const now = new Date('2026-12-10T12:00:00Z');
const history = JSON.parse(readFileSync('static/data/epoch-history.json', 'utf8'));
const snapshot = epochSeries(history, undefined, now.getTime());
const week = (
	epoch: number,
	over: Partial<NetworkBlockRewardWeek> = {}
): NetworkBlockRewardWeek => ({
	epoch,
	weekStart: epochRange(epoch).start.toISOString().slice(0, 10),
	blocks: 200_000,
	rewardedBlocks: 150_000,
	amount: epoch * 1e9,
	daysCounted: 7,
	...over
});
const blockWeeks = [104, 105, 106, 107, 108, 109, 110, 111].map((epoch) =>
	week(epoch, epoch === 111 ? { daysCounted: 2 } : epoch === 106 ? { daysCounted: 5 } : {})
);
const build = (weeks = blockWeeks, epochs: typeof snapshot | null = snapshot, at = now) =>
	allWeeks(weeks, epochs, at);
const plottedEpochs = (points: { x: number; y: number }[]) =>
	points.filter((point) => Number.isFinite(point.y)).map((point) => point.x);
// The go-live week is complete from here and epoch 112 is in progress.
const afterGoLive = new Date('2026-12-17T12:00:00Z');
const afterWeeks = [...blockWeeks.slice(0, -1), week(111), week(112, { daysCounted: 1 })];

it('has one row per epoch from the first to the current one', async () => {
	const rows = await build();
	expect(rows.map((row) => row.epoch)).toEqual(Array.from({ length: 111 }, (_, i) => i + 1));
	expect(rows[0].label).toBe('Oct 30 – Nov 5, 2024');
	expect(rows.filter((row) => row.inProgress).map((row) => row.epoch)).toEqual([111]);
});

it('allocates what the recorded history paid in every epoch from 1 to 110', async () => {
	const rows = await build();
	expect(history.epochs).toHaveLength(110);
	expect(rows.slice(0, 110).map((row) => row.allocated)).toEqual(
		history.epochs.map((row: { reward: number }) => row.reward)
	);
});

it('pays the recorded weekly reward through epoch 110 and ignores its block rewards', async () => {
	const rows = await build();
	for (const row of rows.slice(0, 110))
		expect(row).toMatchObject({
			paid: history.epochs[row.epoch - 1].reward,
			paidBy: 'weekly',
			complete: null
		});
	expect(rows).toEqual(await build(blockWeeks.filter((row) => row.epoch === 111)));
});

it('pays block rewards from epoch 111', async () => {
	const rows = await build();
	expect(rows[110]).toMatchObject({ paid: 111_000, paidBy: 'block', complete: false });
	const later = await build(afterWeeks, snapshot, afterGoLive);
	expect(later[110]).toMatchObject({ paid: 111_000, paidBy: 'block', complete: true });
	expect(later[111]).toMatchObject({ paid: 112_000, paidBy: 'block', complete: false });
});

it('plots weekly and block weeks as separate lines', async () => {
	const rows = await build(afterWeeks, snapshot, afterGoLive);
	const weekly = paidPoints(rows, 'weekly');
	expect(weekly).toEqual(rows.slice(0, 110).map((row) => ({ x: row.epoch, y: row.allocated })));
	const block = paidPoints(rows, 'block');
	expect(block.map((point) => point.x)).toEqual([111, 112]);
	expect(block[0].y).toBe(111_000);
	expect(block[1].y).toBeNaN();
});

it('keeps the current week and incomplete weeks off the block rewards line', async () => {
	expect(plottedEpochs(paidPoints(await build(), 'block'))).toEqual([]);
	// Seven counted days do not make the current week complete.
	const seven = await build([...blockWeeks.slice(0, -1), week(111)]);
	expect(plottedEpochs(paidPoints(seven, 'block'))).toEqual([]);
	const gap = await build(
		[week(111), week(112, { daysCounted: 5 }), week(113), week(114, { daysCounted: 2 })],
		snapshot,
		new Date('2026-12-31T12:00:00Z')
	);
	expect(plottedEpochs(paidPoints(gap, 'block'))).toEqual([111, 113]);
});

it('treats a week the source left out as missing, not zero', async () => {
	const rows = await build([], snapshot, afterGoLive);
	expect(rows[110]).toMatchObject({ paid: null, complete: false });
	expect(allWeeksTable(rows)[1]).toEqual([
		`111: ${epochRange(111).label} (go-live week, some days missing)`,
		rows[110].allocated.toLocaleString('en-US'),
		MISSING,
		'Block rewards'
	]);
});

it.each([null, epochSeries(null, undefined, now.getTime())])(
	'keeps allocated and block rewards when the snapshot is missing',
	async (epochs) => {
		const full = await build(afterWeeks, snapshot, afterGoLive);
		const rows = await build(afterWeeks, epochs, afterGoLive);
		expect(rows.map((row) => row.allocated)).toEqual(full.map((row) => row.allocated));
		expect(rows.slice(110)).toEqual(full.slice(110));
		expect(rows.slice(0, 110).every((row) => row.paid === null)).toBe(true);
		expect(plottedEpochs(paidPoints(rows, 'weekly'))).toEqual([]);
		expect(allWeeksTable(rows)[2]).toEqual([
			'110: Dec 2 – Dec 8, 2026',
			'2,198,882',
			MISSING,
			'Weekly distribution'
		]);
	}
);

it('tabulates the weeks newest first with the go-live and current weeks labelled', async () => {
	const table = allWeeksTable(await build());
	expect(table).toHaveLength(111);
	expect(table[0]).toEqual([
		'111: Dec 9 – Dec 15, 2026 (go-live week, in progress)',
		expect.stringMatching(/^2,\d{3},\d{3}$/),
		'111,000',
		'Block rewards'
	]);
	expect(table[1]).toEqual([
		'110: Dec 2 – Dec 8, 2026',
		'2,198,882',
		'2,198,882',
		'Weekly distribution'
	]);
	// Missing days of test block rewards do not mark a week the weekly distribution paid.
	expect(table[5][0]).toBe(`106: ${epochRange(106).label}`);
	expect(table.at(-1)).toEqual([
		'1: Oct 30 – Nov 5, 2024',
		'3,000,000',
		'3,000,000',
		'Weekly distribution'
	]);
	// The chart marks a row at the epoch its first cell starts with.
	expect(table.map(rowEpoch)).toEqual(Array.from({ length: 111 }, (_, index) => 111 - index));
	const later = allWeeksTable(await build(afterWeeks, snapshot, afterGoLive));
	expect(later[0][0]).toBe('112: Dec 16 – Dec 22, 2026 (in progress)');
	expect(later[1][0]).toBe('111: Dec 9 – Dec 15, 2026 (go-live week)');
});

const ready: Source<NetworkBlockRewardWeek[]> = {
	state: 'ready',
	value: blockWeeks,
	asOf: now.getTime()
};
const chart = (props: Parameters<typeof AllWeeksChart>[1]) =>
	render(AllWeeksChart, { props }).body.replace(/<!--[\s\S]*?-->/g, '');
const visible = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

it('draws the allocation as an area with the paid lines split at go-live', async () => {
	const rows = await build(afterWeeks, snapshot, afterGoLive);
	const html = chart({ source: ready, rows, onretry: () => {} });
	expect(plots.map((plot) => [plot.tone ?? 'accent', plot.area ?? true])).toEqual([
		['accent', true],
		['hi', false],
		['hi', false]
	]);
	expect(plottedEpochs(plots[0].points)).toHaveLength(112);
	expect(plottedEpochs(plots[1].points)).toEqual(rows.slice(0, 110).map((row) => row.epoch));
	expect(plottedEpochs(plots[2].points)).toEqual([111]);
	// The one complete block week has no line to show, so a dot marks it.
	const lines = [...html.matchAll(/<path d="([^"]*)" fill="none" class="stroke-hi"([^>]*)>/g)];
	expect(lines).toHaveLength(2);
	expect(lines[1][1]).toMatch(/^M[\d.]+,[\d.]+Z$/);
	expect(html.match(/<circle\b[^>]*class="fill-hi"/g)).toHaveLength(1);
	// The allocated label sits above its line and the block rewards label below its point.
	const labelY = (name: string) =>
		Number(html.match(new RegExp(`y="([\\d.]+)"[^>]*>[^<]* ${name}</text>`))![1]);
	expect(labelY('block rewards') - labelY('allocated')).toBeGreaterThan(40);
	const text = visible(html);
	expect(text).toContain('M allocated');
	expect(text).toContain('111k block rewards');
	expect(text.match(/\d[\d.,]*[kMB]? block rewards/g)).toHaveLength(1);
	expect(html).toContain('data-switch-rule');
});

it('explains the go-live week in the summary, annotation, legend and table', async () => {
	const html = chart({ source: ready, rows: await build(), onretry: () => {} });
	const text = visible(html);
	expect(html).not.toContain('class="fill-hi"');
	expect(html).toContain('>Allocated vs paid · all weeks</h2>');
	expect(text).toContain(
		'VOI allocated to each week and VOI paid. Through epoch 110 the weekly distribution paid the whole allocation. Real-time block rewards went live in epoch 111 (the week of December 9, 2026) and pay a set amount per block, so the comparison starts there. Block rewards in epochs 104 to 110 were a test and are not counted.'
	);
	expect(text).toContain(
		'The block rewards line leaves out the week in progress and any week with missing days.'
	);
	expect(text).toContain('Real-time rewards go live');
	expect(text).toContain(
		'Epoch 111, December 9, 2026: real-time block rewards replace the weekly distribution. The comparison starts here.'
	);
	expect(text).toContain('(go-live week, in progress)');
	expect(text).not.toContain('Block rewards only');
	expect(text).not.toContain('falls below the allocation');
	expect(text).not.toMatch(/payout/i);
	const legend = html.match(/<ul aria-label="[^"]* legend"[\s\S]*?<\/ul>/)?.[0] ?? '';
	expect(visible(legend).trim()).toBe('Allocated Paid');
	const headers = [...html.matchAll(/<th\b[^>]*>([^<]+)<\/th>/g)].map((match) => match[1]);
	expect(headers).toEqual(['Epoch and week (UTC)', 'Allocated (VOI)', 'Paid (VOI)', 'Paid by']);
});

it('shows the loading, error and stale states', async () => {
	const rows = await build();
	const onretry = () => {};
	expect(chart({ source: { state: 'loading' }, rows: null, onretry })).toContain(
		'aria-busy="true"'
	);
	expect(chart({ source: ready, rows: null, onretry })).toContain('aria-busy="true"');
	const error = chart({ source: { state: 'error', error: 'down' }, rows: null, onretry });
	expect(error).toContain("Couldn't load Allocated vs paid · all weeks.");
	expect(error).toContain('Retry');
	expect(error).not.toContain('<svg');
	const stale = chart({ source: { ...ready, state: 'stale' }, rows, onretry });
	expect(stale).toContain('Stale - data as of 2026-12-10 12:00:00 UTC');
	expect(stale).toContain('Retry');
	expect(stale).toContain('<svg');
	// No block reward rows at all still leaves the allocation.
	const none = chart({
		source: { state: 'empty', value: [], asOf: now.getTime() },
		rows: await build([]),
		onretry
	});
	expect(none).toContain('<svg');
});
