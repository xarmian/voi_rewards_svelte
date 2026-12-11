import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import type { ProposerBlockRewardWeek } from '$lib/wallet/blockRewards';
import type { Source } from '$lib/wallet/read';
import type { Eligibility } from '$lib/network/eligibility';
import { comma, shortAddr } from '$lib/ds/format';
import { proposerSortValue } from '$lib/network/proposerView';
import { favorites } from '../../../../stores/favorites';
import { nicknames } from '$lib/stores/nicknames';

const mocks = vi.hoisted(() => ({
	page: { url: new URL('https://example.test/analytics/proposers') },
	source: { state: 'loading' } as Source<unknown>,
	names: {} as Record<string, string>,
	epochs: [] as number[],
	eligibility: { state: 'loading' } as Source<Eligibility>,
	goto: vi.fn(),
	retryProposers: vi.fn(),
	retryEligibility: vi.fn(),
	balanceOpen: vi.fn(),
	drawn: [] as { name: string; props: Record<string, unknown> }[]
}));
/** Renders the real component and records its props, so its callbacks can be called. */
const recorded = vi.hoisted(
	() => (name: string, load: () => Promise<unknown>) => async (): Promise<{ default: unknown }> => {
		const original = (await load()) as { default: (...args: unknown[]) => unknown };
		return {
			default: (...args: unknown[]) => {
				mocks.drawn.push({ name, props: args[1] as Record<string, unknown> });
				return original.default(...args);
			}
		};
	}
);
vi.mock('$app/state', () => ({ page: mocks.page }));
vi.mock('$app/navigation', () => ({ goto: mocks.goto }));
vi.mock(
	'$lib/ds/Tabs/Tabs.svelte',
	recorded('tabs', () => vi.importActual('$lib/ds/Tabs/Tabs.svelte'))
);
vi.mock(
	'$lib/ds/Button/Button.svelte',
	recorded('button', () => vi.importActual('$lib/ds/Button/Button.svelte'))
);
vi.mock(
	'$lib/ds/DataTable/DataTable.svelte',
	recorded('table', () => vi.importActual('$lib/ds/DataTable/DataTable.svelte'))
);
vi.mock(
	'$lib/ds/InlineAlert/InlineAlert.svelte',
	recorded('alert', () => vi.importActual('$lib/ds/InlineAlert/InlineAlert.svelte'))
);
vi.mock('$lib/network/eligibilitySource.svelte', () => ({
	createEligibilitySource: () => ({ source: mocks.eligibility, retry: mocks.retryEligibility })
}));
vi.mock('$lib/network/balanceSource.svelte', () => ({
	createBalanceSource: () => ({ values: {}, open: mocks.balanceOpen })
}));
vi.mock('$lib/network/proposers.svelte', () => ({
	PROPOSER_LIMIT: 500,
	createProposerWeek: (getEpoch: () => number) => {
		mocks.epochs.push(getEpoch());
		return { source: mocks.source, names: mocks.names, retry: mocks.retryProposers };
	}
}));
import Page from './+page.svelte';

const A = 'A'.repeat(58);
const B = 'B'.repeat(58);
const now = Date.parse('2026-12-10T12:00:00Z');
const row = (
	proposer: string,
	over: Partial<ProposerBlockRewardWeek> = {}
): ProposerBlockRewardWeek => ({
	proposer,
	blocks: 12_345,
	rewardedBlocks: 6_789,
	amount: 33_945_500_000,
	daysCounted: 7,
	...over
});
const ready = (value: ProposerBlockRewardWeek[]) => ({
	state: 'ready' as const,
	value,
	asOf: now
});
function show(
	query = '',
	source: Source<unknown> = { state: 'loading' },
	names = {},
	eligibility: Source<Eligibility> = { state: 'loading' }
) {
	mocks.page.url = new URL(`https://example.test/analytics/proposers${query}`);
	mocks.source = source;
	mocks.names = names;
	mocks.eligibility = eligibility;
	mocks.drawn = [];
	const { body, head } = render(Page);
	const html = body.replace(/<!--[\s\S]*?-->/g, '');
	return { html, head, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
}
const selected = (html: string) =>
	[...html.matchAll(/<option\b([^>]*)>/g)]
		.filter((match) => /\bselected\b/.test(match[1]))
		.map((match) => match[1].match(/value="(\d+)"/)?.[1]);

beforeEach(() => {
	vi.useFakeTimers({ now });
	mocks.epochs = [];
	vi.clearAllMocks();
});
afterEach(() => {
	favorites.reset();
	nicknames.reset();
	vi.useRealTimers();
});

it('defaults to the current week with a labelled picker, newest first', () => {
	const { html, head, text } = show();
	expect(html).toMatch(/<h1\b[^>]*>Top block proposers<\/h1>/);
	expect(head).toContain('<title>Top block proposers | voirewards</title>');
	expect(head).toContain('name="description"');
	expect(html).toContain('<label for="proposer-week"');
	expect(html).toContain('<select id="proposer-week"');
	const options = [...html.matchAll(/<option\b[^>]*>([^<]*)<\/option>/g)].map((m) => m[1].trim());
	expect(options).toHaveLength(8);
	expect(options[0]).toBe('Dec 9 – Dec 15, 2026 (in progress)');
	expect(options[1]).toBe('Dec 2 – Dec 8, 2026');
	expect(options.at(-1)).toBe('Oct 21 – Oct 27, 2026');
	expect(selected(html)).toEqual(['111']);
	expect(mocks.epochs).toEqual([111]);
	expect(html).toContain('href="/analytics"');
	expect(text).not.toMatch(/payout/i);
});

it.each([
	['?epoch=104', 104],
	['?epoch=110', 110],
	['?epoch=103', 111],
	['?epoch=112', 111],
	['?epoch=', 111],
	['?epoch=abc', 111],
	['?epoch=110.5', 111],
	['?epoch=%3Cscript%3E', 111]
])('reads the week from %s', (query, epoch) => {
	const { html } = show(query);
	expect(mocks.epochs).toEqual([epoch]);
	expect(selected(html)).toEqual([String(epoch)]);
});

it('keeps the chosen week in the address as a new history entry', () => {
	const source = readFileSync(new URL('./+page.svelte', import.meta.url), 'utf8');
	expect(source).toContain('onchange={(event) => go({ epoch: event.currentTarget.value })}');
	expect(source).toContain(
		'goto(proposersUrl(page.url, change), { keepFocus: true, noScroll: true })'
	);
});

it('says the current week is still in progress, without calling data missing', () => {
	const { text } = show('', ready([row(A, { daysCounted: 2 })]));
	expect(text).toContain('Epoch 111, Dec 9 – Dec 15, 2026 (UTC). This week is still in progress.');
	expect(text).not.toContain('missing');
	expect(text).not.toContain('Weekly rewards were also paid');
});

it('says when a past week has missing days, and that weekly rewards were also paid', () => {
	const missing = show('?epoch=109', ready([row(A, { daysCounted: 6 })])).text;
	expect(missing).toContain('Data for some days of this week is missing.');
	expect(missing).not.toContain('This week is still in progress');
	const complete = show('?epoch=109', ready([row(A)])).text;
	expect(complete).not.toContain('missing');
	expect(complete).toContain('Weekly rewards were also paid for this week and are not included.');
});

it('ranks the proposers, links each wallet and falls back to the short address', () => {
	const { html } = show('?epoch=110', ready([row(A), row(B, { amount: 1_500_000 })]), {
		[A]: 'alpha.voi'
	});
	const head = html.match(/<thead\b[\s\S]*?<\/thead>/)?.[0] ?? '';
	const headers = [...head.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)]
		.map((m) =>
			m[1]
				.replace(/<[^>]+>/g, ' ')
				.replace(/[▾▴]/g, '')
				.replace(/\s+/g, ' ')
				.trim()
		)
		.filter((header) => header && header !== 'Favourite' && header !== 'Details');
	expect(headers).toEqual([
		'Rank',
		'Proposer',
		'Blocks proposed',
		'Blocks rewarded',
		'VOI earned',
		'Eligible now'
	]);
	expect(html).toMatch(new RegExp(`<a href="/wallet/${A}"[^>]*>alpha\\.voi</a>`));
	expect(html).toMatch(new RegExp(`<a href="/wallet/${B}"[^>]*>${shortAddr(B)}</a>`));
	const body = html.match(/<tbody\b[\s\S]*?<\/tbody>/)?.[0] ?? '';
	const cells = [...body.matchAll(/<td\b[^>]*>([^<]*)<\/td>/g)]
		.map((m) => m[1].trim())
		.filter(Boolean);
	expect(cells).toEqual(['1', '12,345', '6,789', '33,945.5', '2', '12,345', '6,789', '1.5']);
});

it('escapes a name', () => {
	const { html } = show('', ready([row(A)]), { [A]: '<img src=x>' });
	expect(html).not.toContain('<img src=x>');
});

it('shows the loading, error and empty states', () => {
	expect(show().html).toContain('aria-busy="true"');
	const error = show('?epoch=110', { state: 'error', error: 'down' });
	expect(error.text).toContain('Unable to load Top block proposers, Dec 2 – Dec 8, 2026.');
	expect(error.text).toContain('Retry');
	const empty = show('?epoch=110', { state: 'empty', value: [], asOf: now });
	expect(empty.text).toContain('No block rewards recorded for this week');
});

const eligible = (...addresses: string[]): Source<Eligibility> => ({
	state: 'ready',
	asOf: now,
	value: {
		asOf: '2026-12-10T12:00:00.000Z',
		inBand: 131,
		eligibleInBand: 96,
		onlineStake: 500,
		eligibleStake: 300,
		eligibleAddresses: new Set(addresses)
	}
});
const failed: Source<Eligibility> = { state: 'error', error: 'down' };
const address = (index: number) => `P${String(index).padStart(57, '0')}`;
const many = (count: number) => ready(Array.from({ length: count }, (_, i) => row(address(i + 1))));
const wallets = (html: string) => [...html.matchAll(/href="\/wallet\/(\w+)"/g)].map((m) => m[1]);
/** Ranks of the rows drawn, after the favourite cell; every other row is hidden details. */
const ranks = (html: string) =>
	[...html.matchAll(/<tr\b[^>]*>\s*(?:<td\b[^>]*>[\s\S]*?<\/td>\s*)?<td\b[^>]*>(\d+)<\/td>/g)].map(
		(m) => Number(m[1])
	);
const pills = (html: string) =>
	[
		...html.matchAll(/<td\b[^>]*>\s*<span[^>]*>\s*<span aria-hidden="true">.<\/span>\s*([\w ]+)/g)
	].map((m) => m[1].trim());
const props = (name: string) => mocks.drawn.filter((entry) => entry.name === name);
const button = (label: 'previous' | 'next') =>
	props('button').filter(({ props }) => 'aria-disabled' in props)[label === 'previous' ? 0 : 1]
		.props as { onclick: () => void; 'aria-disabled'?: boolean; disabled?: boolean };
const moved = () => mocks.goto.mock.calls.map(([url]) => (url as URL).search);

it('introduces the whole list of proposers', () => {
	const { head, text } = show('?epoch=110', ready([row(A)]));
	expect(text).toContain('Every account that proposed a block in the week, ordered by VOI earned.');
	expect(text).toContain(
		'Eligible means the account can earn block rewards now, whichever week is shown.'
	);
	expect(head).toContain('Every account that proposed a block');
	expect(text).not.toContain('up to');
});

it('pages through every proposer and keeps each rank', () => {
	const second = show('?epoch=110&page=2', many(112));
	expect(ranks(second.html)).toEqual(Array.from({ length: 25 }, (_, i) => i + 26));
	expect(second.text).toContain('Showing 26–50 of 112 proposers');
	expect(second.text).toContain('Page 2 of 5');
	expect(second.html).toMatch(/aria-live="polite"[^>]*>\s*Showing 26–50/);
	expect(ranks(show('?page=99', many(112)).html)).toEqual(
		Array.from({ length: 12 }, (_, i) => i + 101)
	);
	expect(ranks(show('?page=abc', many(112)).html)[0]).toBe(1);
});

it('moves between pages, and ignores a press at either end without disabling the button', () => {
	show('?epoch=110&show=ineligible&page=2', many(60), {}, eligible());
	button('previous').onclick();
	button('next').onclick();
	expect(moved()).toEqual(['?epoch=110&show=ineligible', '?epoch=110&show=ineligible&page=3']);
	expect(mocks.goto.mock.calls[0][1]).toEqual({ keepFocus: true, noScroll: true });

	mocks.goto.mockClear();
	const first = show('?page=1', many(60));
	expect(first.html).toContain('aria-disabled="true"');
	expect(first.html).not.toMatch(/<button\b[^>]*\sdisabled/);
	expect(button('previous')['aria-disabled']).toBe(true);
	expect(button('next')['aria-disabled']).toBeUndefined();
	button('previous').onclick();
	show('?page=3', many(60));
	expect(button('next')['aria-disabled']).toBe(true);
	button('next').onclick();
	expect(mocks.goto).not.toHaveBeenCalled();
});

it('hides the page buttons when everything fits on one page', () => {
	const { text } = show('', many(25));
	expect(text).toContain('Showing 1–25 of 25 proposers');
	expect(text).not.toContain('Next');
	expect(text).not.toContain('Page 1');
});

it('filters by eligibility now and keeps the rank in the whole week', () => {
	const list = many(4);
	const check = eligible(address(2), address(4));
	const all = show('', list, {}, check);
	expect(ranks(all.html)).toEqual([1, 2, 3, 4]);
	expect(pills(all.html)).toEqual(['Not eligible', 'Eligible', 'Not eligible', 'Eligible']);
	const yes = show('?show=eligible', list, {}, check);
	expect(ranks(yes.html)).toEqual([2, 4]);
	expect(pills(yes.html)).toEqual(['Eligible', 'Eligible']);
	expect(yes.text).toContain('Showing 1–2 of 2 proposers');
	const no = show('?show=ineligible', list, {}, check);
	expect(ranks(no.html)).toEqual([1, 3]);
	expect(pills(no.html)).toEqual(['Not eligible', 'Not eligible']);
	expect(ranks(show('?show=other', list, {}, check).html)).toEqual([1, 2, 3, 4]);
});

it('drops the page when the filter changes, and does nothing when it does not', () => {
	show('?epoch=110&page=2', many(60), {}, eligible(address(1)));
	const tabs = props('tabs')[0].props as {
		label: string;
		value: string;
		options: { label: string }[];
		onchange: (value: string) => void;
	};
	expect(tabs.label).toBe('Reward eligibility');
	expect(tabs.value).toBe('all');
	expect(tabs.options.map((option) => option.label)).toEqual(['All', 'Eligible', 'Not eligible']);
	tabs.onchange('all');
	expect(mocks.goto).not.toHaveBeenCalled();
	tabs.onchange('ineligible');
	expect(moved()).toEqual(['?epoch=110&show=ineligible']);
});

it('leads with blocks proposed for accounts that are not eligible', () => {
	const priorities = (query: string) => {
		show(query, many(2), {}, eligible(address(1)));
		const columns = props('table')[0].props.columns as { key: string; priority: number }[];
		return Object.fromEntries(columns.map((column) => [column.key, column.priority]));
	};
	const usual = { rank: 1, proposer: 1, blocks: 2, rewardedBlocks: 2, amount: 1, eligible: 2 };
	expect(priorities('')).toEqual(usual);
	expect(priorities('?show=eligible')).toEqual(usual);
	expect(priorities('?show=ineligible')).toEqual({ ...usual, blocks: 1, amount: 2 });
});

it.each([
	['loading', { state: 'loading' } as Source<Eligibility>],
	['failed', failed]
])('shows every row without a label while eligibility is %s', (_, check) => {
	const { html, text } = show('', many(3), {}, check);
	expect(ranks(html)).toEqual([1, 2, 3]);
	expect(pills(html)).toEqual([]);
	expect(html).toContain('—');
	expect(text.includes('Unable to check which accounts are eligible now.')).toBe(check === failed);
});

it('retries a failed eligibility read from the alert', () => {
	show('', many(3), {}, failed);
	(props('alert')[0].props.onretry as () => void)();
	expect(mocks.retryEligibility).toHaveBeenCalledTimes(1);
	expect(mocks.retryProposers).not.toHaveBeenCalled();
});

it.each(['eligible', 'ineligible'])('never lists unchecked accounts under %s', (filter) => {
	const loading = show(`?show=${filter}`, many(60));
	expect(wallets(loading.html)).toEqual([]);
	expect(loading.html).toContain('aria-busy="true"');
	expect(loading.text).not.toContain('Showing');
	expect(loading.text).not.toContain('Next');

	const error = show(`?show=${filter}`, many(60), {}, failed);
	expect(wallets(error.html)).toEqual([]);
	expect(error.text).toContain('Unable to load');
	expect(error.text).not.toContain('Showing');
	expect(error.text).not.toContain('Next');
	expect(props('alert')).toHaveLength(1);
	(props('table')[0].props.onretry as () => void)();
	expect(mocks.retryEligibility).toHaveBeenCalledTimes(1);
	expect(mocks.retryProposers).not.toHaveBeenCalled();
});

it('retries each read that failed', () => {
	const down = { state: 'error' as const, error: 'down' };
	show('?show=eligible', down, {}, failed);
	(props('table')[0].props.onretry as () => void)();
	expect(mocks.retryProposers).toHaveBeenCalledTimes(1);
	expect(mocks.retryEligibility).toHaveBeenCalledTimes(1);
	vi.clearAllMocks();
	show('', down, {}, eligible());
	(props('table')[0].props.onretry as () => void)();
	expect(mocks.retryProposers).toHaveBeenCalledTimes(1);
	expect(mocks.retryEligibility).not.toHaveBeenCalled();
});

it('names the reason a filtered list is empty', () => {
	const list = many(2);
	expect(show('?show=eligible', list, {}, eligible()).text).toContain(
		'No proposer in this week is eligible now'
	);
	expect(show('?show=ineligible', list, {}, eligible(address(1), address(2))).text).toContain(
		'Every proposer in this week is eligible now'
	);
	const none = { state: 'empty' as const, value: [], asOf: now };
	expect(show('?show=eligible', none, {}, eligible()).text).toContain(
		'No block rewards recorded for this week'
	);
});

it('says the list is limited only when it is full', () => {
	const note = 'This list is limited to the top 500 proposers.';
	expect(show('', many(500)).text).toContain(note);
	expect(show('', many(499)).text).not.toContain('limited');
});

const buttons = (html: string, label: string) =>
	[...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].filter((match) =>
		match[2].replace(/<[^>]+>/g, '').includes(label)
	);

it('offers a labelled search and a favourites-only filter beside the eligibility tabs', () => {
	favorites.toggle(address(2));
	const { html } = show('', many(2), {}, eligible());
	expect(html).toMatch(
		/<label[^>]*for="proposer-search"[^>]*>Filter by address, enVoi name or nickname<\/label>/
	);
	expect(html).toMatch(/<input[^>]*id="proposer-search"[^>]*type="search"/);
	const favourite = buttons(html, 'Favourites only')[0];
	expect(favourite).toBeDefined();
	expect(favourite[0]).toContain('aria-pressed="false"');
	// The star column carries the pressed state for each row.
	expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>[\s\S]*?Favourite/);
	favorites.reset();
	expect(show('', many(2), {}, eligible()).html).not.toContain('Favourites only');
});

it('turns the favourites-only filter off when the last favourite is removed', () => {
	const source = readFileSync(new URL('./+page.svelte', import.meta.url), 'utf8');
	expect(source).toContain('favouritesOnly = false');
});

it('sorts by the same values as the list, without a default sort and never by eligibility', () => {
	const { html } = show('', many(2), {}, eligible());
	const table = props('table')[0].props as {
		sort?: unknown;
		columns: { key: string; sortable?: boolean; sortValue?: unknown }[];
	};
	expect(table.sort).toBeUndefined();
	expect(table.columns.filter((column) => column.sortable).map((column) => column.key)).toEqual([
		'rank',
		'proposer',
		'blocks',
		'rewardedBlocks',
		'amount'
	]);
	expect(table.columns.find((column) => column.key === 'eligible')?.sortable).toBeFalsy();
	for (const column of table.columns) {
		if (column.key in proposerSortValue)
			expect(column.sortValue).toBe(
				proposerSortValue[column.key as keyof typeof proposerSortValue]
			);
	}
	expect(html).not.toMatch(/<th[^>]*aria-sort=/);
});

it('draws the details of a row, including both copies and every statistic', () => {
	nicknames.setNickname(A, 'Alpha node');
	const { html, text } = show(
		'?epoch=110',
		ready([row(A, { blocks: 50, rewardedBlocks: 40, amount: 4_000_000 })]),
		{ [A]: 'alpha.voi' }
	);
	expect(html).toContain(A);
	expect(html).toContain('aria-label="Copy address"');
	expect(html).toContain('aria-label="Copy enVoi name"');
	expect(html).toContain('href="https://app.envoi.sh/#/alpha.voi"');
	expect(html).toContain(`href="/wallet/${A}"`);
	expect(html).toContain(`href="https://block.voi.network/explorer/account/${A}/transactions"`);
	expect(html).toMatch(
		/<a[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*>View in explorer/
	);
	expect(text).toContain('(opens in a new tab)');
	expect(text).toContain('Edit nickname');
	expect(text).toContain('Alpha node');
	for (const label of [
		'Account balance',
		'Blocks proposed',
		'Blocks rewarded',
		"Share of the week's blocks",
		'VOI earned',
		'Eligible now'
	])
		expect(text).toContain(label);
	expect(text).toContain('100%');
	const details = html.match(/<tr id="top-block-proposers-details-[\s\S]*?<\/tr>/)?.[0] ?? '';
	expect(details).toMatch(
		/<dl\b[\s\S]*Account balance[\s\S]*Share of the week's blocks[\s\S]*<\/dl>/
	);
	// The table already repeats its hidden columns here on narrow screens.
	expect(details.match(/Blocks proposed/g)).toHaveLength(1);
});

it('offers Add nickname for a row without one', () => {
	const { text } = show('', ready([row(A)]));
	expect(text).toContain('Add nickname');
});

it('escapes names and nicknames arriving from outside', () => {
	nicknames.setNickname(A, '<b>nick</b>');
	const { html, text } = show('', ready([row(A)]), { [A]: '<img src=x>.voi' });
	expect(html).not.toContain('<img src=x>');
	expect(html).not.toContain('<b>nick</b>');
	expect(html).toContain('&lt;img src=x>.voi');
	expect(html).toContain('&lt;b>nick&lt;/b>');
	expect(text).toContain('&lt;img src=x>.voi');
});

it('leaves the share out when the week reached the proposer limit', () => {
	expect(show('', many(500)).text).not.toContain("Share of the week's blocks");
});

it('sums every filtered row across pages into the footer', () => {
	const { html } = show('?epoch=110&page=2', many(112));
	const foot = html.match(/<tfoot\b[\s\S]*?<\/tfoot>/)?.[0] ?? '';
	expect(foot).toContain('Total (112 accounts)');
	expect(foot).toContain(`>${comma(112 * 12_345)}<`);
	expect(foot).toContain(`>${comma(112 * 6_789)}<`);
	expect(foot).toContain(`>${comma((112 * 33_945_500_000) / 1e6, 2)}<`);
});

it('keeps the footer sums in both column layouts', () => {
	const foot = (query: string) => {
		const { html } = show(query, many(3), {}, eligible());
		return html.match(/<tfoot\b[\s\S]*?<\/tfoot>/)?.[0] ?? '';
	};
	for (const query of ['', '?show=ineligible']) {
		const markup = foot(query);
		expect(markup).toContain('Total (3 accounts)');
		expect(markup).toContain(`>${comma(3 * 12_345)}<`);
		expect(markup).toContain(`>${comma(3 * 6_789)}<`);
		expect(markup).toContain(`>${comma((3 * 33_945_500_000) / 1e6, 2)}<`);
	}
});

it('downloads only a settled list with rows', () => {
	const disabled = (html: string) => buttons(html, 'Download CSV')[0][0].includes('disabled');
	expect(disabled(show('', ready([row(A)])).html)).toBe(false);
	expect(disabled(show().html)).toBe(true);
	expect(disabled(show('?show=eligible', many(2)).html)).toBe(true);
	expect(disabled(show('?show=eligible', many(2), {}, failed).html)).toBe(true);
});

it('reads a balance only when a row details opens', () => {
	show('', ready([row(A)]));
	const table = props('table')[0].props as {
		ondetails: (row: ProposerBlockRewardWeek, open: boolean) => void;
	};
	table.ondetails(row(A), false);
	expect(mocks.balanceOpen).not.toHaveBeenCalled();
	table.ondetails(row(A), true);
	expect(mocks.balanceOpen).toHaveBeenCalledWith(A);
});

it('names the reason a search or favourites filter is empty', () => {
	const source = readFileSync(new URL('./+page.svelte', import.meta.url), 'utf8');
	expect(source).toContain('No proposers match this filter');
});

it('starts a changed control at page 1 without a history entry, but not a late name', () => {
	const source = readFileSync(new URL('./+page.svelte', import.meta.url), 'utf8');
	expect(source).toContain('replaceState: true');
	expect(source).toContain('keepFocus: true');
	expect(source).toContain('noScroll: true');
	const effect = source.slice(
		source.indexOf('// Search, favourites and sort are page state'),
		source.indexOf('function retry')
	);
	expect(effect).toContain('query');
	expect(effect).toContain('favouritesOnly');
	expect(effect).toContain('sort');
	expect(effect).not.toContain('names');
	expect(effect).not.toContain('nickname');
});

it('exports every filtered row in its order under the week name', () => {
	const source = readFileSync(new URL('./+page.svelte', import.meta.url), 'utf8');
	expect(source).toContain('proposersCSV(sorted)');
	expect(source).toContain('proposersCSVFilename(week.epoch)');
});
