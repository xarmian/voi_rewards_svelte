import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import { MISSING } from '$lib/ds/format';
import type { NetworkBlockRewardWeek } from '$lib/wallet/blockRewards';
import type { Source } from '$lib/wallet/read';
import { epochRange } from '../calendar';
import { allWeeks, allWeeksTable, blockRewardPoints, rowEpoch } from './allWeeks';
import AllWeeksChart from './AllWeeksChart.svelte';
import { epochSeries } from './series';

const plots = vi.hoisted(() => [] as { points: { x: unknown; y: number }[]; tone?: string }[]);
vi.mock('$lib/ds/charts/LineChart.svelte', async (original) => {
	const actual = await original<typeof import('$lib/ds/charts/LineChart.svelte')>();
	return {
		default: (...args: Parameters<typeof actual.default>) => {
			plots.push({ points: args[1].points, tone: args[1].tone });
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
const build = (weeks = blockWeeks, epochs: typeof snapshot | null = snapshot) =>
	allWeeks(weeks, epochs, now);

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

it('carries both figures in the overlap weeks', async () => {
	const rows = await build();
	for (const epoch of [104, 105, 106, 107, 108, 109, 110])
		expect(rows[epoch - 1]).toMatchObject({
			weeklyRewards: history.epochs[epoch - 1].reward,
			blockRewards: epoch * 1000
		});
});

it('has no weekly reward from epoch 111 and no block rewards before epoch 104', async () => {
	const rows = await build();
	expect(rows[110]).toMatchObject({ weeklyRewards: 'none', blockRewards: 111_000 });
	expect(rows.slice(0, 103).every((row) => row.blockRewards === null)).toBe(true);
	expect(rows.slice(0, 103).every((row) => row.complete === null)).toBe(true);
});

it('keeps the current week and incomplete weeks off the plotted line', async () => {
	const rows = await build();
	expect(rows[105].complete).toBe(false);
	const plotted = blockRewardPoints(rows);
	expect(plotted).toHaveLength(111);
	expect(plotted.filter((point) => Number.isFinite(point.y))).toEqual(
		[104, 105, 107, 108, 109, 110].map((x) => ({ x, y: x * 1000 }))
	);
	// Seven counted days do not make the current week complete.
	const seven = await build([...blockWeeks.slice(0, -1), week(111)]);
	expect(blockRewardPoints(seven).at(-1)!.y).toBeNaN();
});

it('treats a week the source left out as missing, not zero', async () => {
	const rows = await build(blockWeeks.filter((row) => row.epoch !== 108));
	expect(rows[107]).toMatchObject({ blockRewards: null, complete: false });
	expect(allWeeksTable(rows)[3]).toEqual([
		`108: ${epochRange(108).label} (some days missing)`,
		rows[107].allocated.toLocaleString('en-US'),
		rows[107].allocated.toLocaleString('en-US'),
		MISSING
	]);
});

it.each([null, epochSeries(null, undefined, now.getTime())])(
	'keeps allocated and block rewards when the snapshot is missing',
	async (epochs) => {
		const full = await build();
		const rows = await build(blockWeeks, epochs);
		expect(rows.map((row) => row.allocated)).toEqual(full.map((row) => row.allocated));
		expect(rows.map((row) => row.blockRewards)).toEqual(full.map((row) => row.blockRewards));
		expect(rows.slice(0, 110).every((row) => row.weeklyRewards === null)).toBe(true);
		expect(rows[110].weeklyRewards).toBe('none');
	}
);

it('tabulates the weeks newest first with in-progress and incomplete weeks labelled', async () => {
	const table = allWeeksTable(await build());
	expect(table).toHaveLength(111);
	expect(table[0]).toEqual([
		'111: Dec 9 – Dec 15, 2026 (in progress)',
		expect.stringMatching(/^2,\d{3},\d{3}$/),
		'None',
		'111,000'
	]);
	expect(table[1]).toEqual(['110: Dec 2 – Dec 8, 2026', '2,198,882', '2,198,882', '110,000']);
	expect(table[5][0]).toBe(`106: ${epochRange(106).label} (some days missing)`);
	expect(table.at(-1)).toEqual(['1: Oct 30 – Nov 5, 2024', '3,000,000', '3,000,000', 'None']);
	// The chart marks a row at the epoch its first cell starts with.
	expect(table.map(rowEpoch)).toEqual(Array.from({ length: 111 }, (_, index) => 111 - index));
});

const ready: Source<NetworkBlockRewardWeek[]> = {
	state: 'ready',
	value: blockWeeks,
	asOf: now.getTime()
};
const chart = (props: Parameters<typeof AllWeeksChart>[1]) =>
	render(AllWeeksChart, { props }).body.replace(/<!--[\s\S]*?-->/g, '');
const visible = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

it('draws two labelled lines, the switch at epoch 111 and a plain summary', async () => {
	const html = chart({ source: ready, rows: await build(), onretry: () => {} });
	expect(plots.map((plot) => plot.tone ?? 'accent')).toEqual(['accent', 'hi']);
	expect(plots[0].points).toHaveLength(111);
	expect(plots[0].points.every((point) => Number.isFinite(point.y))).toBe(true);
	const text = visible(html);
	expect(html).toContain('>Allocated vs paid · all weeks</h2>');
	expect(text).toContain('M allocated');
	expect(text).toContain('110k block rewards');
	expect(html).toContain('data-switch-rule');
	expect(text).toContain('Block rewards only');
	expect(text).toContain('Through epoch 110 the whole weekly allocation was split among accounts.');
	expect(text).toContain(
		'From epoch 111 only real-time block rewards pay, a set amount per block.'
	);
	expect(text).toContain('Both paid in epochs 104 to 110.');
	expect(text).not.toMatch(/payout/i);
	const headers = [...html.matchAll(/<th\b[^>]*>([^<]+)<\/th>/g)].map((match) => match[1]);
	expect(headers).toEqual([
		'Epoch and week (UTC)',
		'Allocated (VOI)',
		'Weekly rewards paid (VOI)',
		'Block rewards paid (VOI)'
	]);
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
