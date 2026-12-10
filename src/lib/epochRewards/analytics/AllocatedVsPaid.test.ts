import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import { allocatedVsPaid, type AllocatedVsPaidWeek } from '../calendar';
import AllocatedVsPaid from './AllocatedVsPaid.svelte';

// The weeks load in an effect, which a server render does not run, so the table gets them here.
const table = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock('$lib/ds/DataTable/DataTable.svelte', async (original) => {
	const actual = await original<typeof import('$lib/ds/DataTable/DataTable.svelte')>();
	return {
		default: (...args: Parameters<typeof actual.default>) =>
			actual.default(args[0], { ...args[1], rows: table.rows, state: 'ready' })
	};
});
afterEach(() => void (table.rows = []));

const card = async (now: string) => {
	const days = [
		{ day: '2026-12-08', amount: 50_000_000_000 },
		{ day: '2026-12-09', amount: 550_000_000_000 }
	];
	const weeks: AllocatedVsPaidWeek[] = await allocatedVsPaid(days, {
		now: new Date(now),
		days: 31,
		weeks: 4
	});
	table.rows = weeks;
	const html = render(AllocatedVsPaid, {
		props: { source: { state: 'loading' }, days: 31 }
	}).body.replace(/<!--[\s\S]*?-->/g, '');
	const text = (part: string) =>
		part
			.replace(/<[^>]+>/g, ' ')
			.replace(/\s+/g, ' ')
			.trim();
	const body = html.match(/<tbody\b[\s\S]*?<\/tbody>/)?.[0] ?? '';
	return {
		text: text(html),
		rows: [...body.matchAll(/<tr\b[\s\S]*?<\/tr>/g)].map((match) => text(match[0]))
	};
};

it('says where the comparison starts and shows earlier weeks as paid in full', async () => {
	const { text, rows } = await card('2026-12-10T12:00:00Z');
	expect(text).toContain('Allocated vs paid · last 4 weeks');
	expect(text).toContain(
		'Real-time block rewards went live in the week of December 9, 2026, and the comparison starts there. Earlier weeks were paid in full by the weekly distribution; block rewards in those weeks were a test and are not counted.'
	);
	expect(text).not.toContain('falls below the allocation');
	expect(rows).toHaveLength(5);
	expect(rows[0]).toContain('Dec 9 – Dec 15, 2026 (go-live week, in progress)');
	expect(rows[0]).toContain('550,000');
	expect(rows[0]).not.toContain('Paid in full');
	expect(rows[0]).not.toContain('%');
	expect(rows[1]).toContain('Dec 2 – Dec 8, 2026 2,198,882 2,198,882 Paid in full');
	for (const row of rows.slice(1)) {
		expect(row).toContain('Paid in full');
		expect(row).not.toContain('(');
	}
});

it('shows the paid share of the go-live week once it is complete', async () => {
	const { rows } = await card('2026-12-17T12:00:00Z');
	expect(rows[0]).toContain('Dec 16 – Dec 22, 2026 (in progress)');
	expect(rows[1]).toContain('Dec 9 – Dec 15, 2026 (go-live week)');
	expect(rows[1]).toMatch(/550,000 \d+\.\d%/);
	expect(rows[2]).toContain('Paid in full');
});
