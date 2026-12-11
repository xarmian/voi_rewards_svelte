import { describe, expect, it } from 'vitest';
import type { ProposerBlockRewardWeek } from '$lib/wallet/blockRewards';
import {
	chosenFilter,
	chosenPage,
	filterProposers,
	PAGE_SIZE,
	pageOf,
	pageText,
	proposersUrl,
	rankProposers,
	tableState,
	type ProposerChoices,
	type ProposerFilter
} from './proposerView';

const rows = (count: number): ProposerBlockRewardWeek[] =>
	Array.from({ length: count }, (_, i) => ({
		proposer: `P${i + 1}`,
		blocks: 10,
		rewardedBlocks: 8,
		amount: 1_000_000,
		daysCounted: 7
	}));

describe('address parameters', () => {
	it.each([
		['eligible', 'eligible'],
		['ineligible', 'ineligible'],
		['all', 'all'],
		['Eligible', 'all'],
		['toString', 'all'],
		['', 'all'],
		[null, 'all']
	])('reads show=%s as %s', (value, filter) => expect(chosenFilter(value)).toBe(filter));

	it.each([
		['2', 2],
		['1', 1],
		['0', 1],
		['-1', 1],
		['1.5', 1],
		['1e2', 1],
		[' 2', 1],
		['abc', 1],
		['', 1],
		[null, 1]
	])('reads page=%s as %s', (value, page) => expect(chosenPage(value)).toBe(page));

	const url = new URL('https://example.test/analytics/proposers?epoch=110&show=eligible&page=3');
	it.each([
		[{ epoch: '109' }, '?epoch=109&show=eligible'],
		[{ show: 'ineligible' as const }, '?epoch=110&show=ineligible'],
		[{ show: 'all' as const }, '?epoch=110'],
		[{ page: 2 }, '?epoch=110&show=eligible&page=2'],
		[{ page: 1 }, '?epoch=110&show=eligible']
	])('changes the address for %j', (change, search) => {
		expect(proposersUrl(url, change).search).toBe(search);
		expect(url.searchParams.get('page')).toBe('3');
	});
});

describe('paging', () => {
	it('holds 25 rows a page, with a short last page', () => {
		expect(PAGE_SIZE).toBe(25);
		const all = rows(112);
		const second = pageOf(all, 2);
		expect(second).toMatchObject({ page: 2, pages: 5, first: 26, last: 50, total: 112 });
		expect(second.rows).toEqual(all.slice(25, 50));
		const last = pageOf(all, 5);
		expect(last).toMatchObject({ page: 5, first: 101, last: 112 });
		expect(last.rows).toHaveLength(12);
	});

	it.each([
		[25, 1],
		[26, 2],
		[50, 2],
		[51, 3]
	])('splits %i rows into %i pages', (count, pages) =>
		expect(pageOf(rows(count), 1).pages).toBe(pages)
	);

	it('clamps a page that is too high to the last one', () => {
		expect(pageOf(rows(30), 99).page).toBe(2);
		expect(pageOf(rows(30), chosenPage('9'.repeat(400))).page).toBe(2);
		expect(pageOf([], 4)).toEqual({ page: 1, pages: 1, first: 0, last: 0, total: 0, rows: [] });
	});

	it('describes the rows shown', () => {
		expect(pageText(pageOf(rows(112), 2))).toBe('Showing 26–50 of 112 proposers');
		expect(pageText(pageOf(rows(1), 1))).toBe('Showing 1 of 1 proposer');
		expect(pageText(pageOf(rows(0), 1))).toBe('');
	});
});

describe('eligibility filter', () => {
	const ranked = rankProposers(rows(4));
	const eligible = new Set(['P2', 'P4']);
	const choices = (filter: ProposerFilter, set?: Set<string>): ProposerChoices => ({
		filter,
		eligible: set,
		favouritesOnly: false,
		favourites: [],
		query: ''
	});
	const ranks = (filter: ProposerFilter, set?: Set<string>) =>
		filterProposers(ranked, choices(filter, set)).map((row) => row.rank);

	it('keeps each account at its rank in the whole list', () => {
		expect(ranks('all', eligible)).toEqual([1, 2, 3, 4]);
		expect(ranks('eligible', eligible)).toEqual([2, 4]);
		expect(ranks('ineligible', eligible)).toEqual([1, 3]);
	});

	it('gives a filtered view no rows while eligibility is unknown', () => {
		expect(ranks('all')).toEqual([1, 2, 3, 4]);
		expect(ranks('eligible')).toEqual([]);
		expect(ranks('ineligible')).toEqual([]);
	});

	it.each([
		['all', 'ready', 'loading', 'ready'],
		['all', 'ready', 'error', 'ready'],
		['all', 'error', 'ready', 'error'],
		['eligible', 'ready', 'loading', 'loading'],
		['ineligible', 'ready', 'error', 'error'],
		['eligible', 'stale', 'ready', 'stale'],
		['eligible', 'loading', 'error', 'loading'],
		['eligible', 'error', 'loading', 'error'],
		['eligible', 'empty', 'error', 'empty'],
		['ineligible', 'ready', 'ready', 'ready']
	] as const)('shows %s with proposers %s and eligibility %s as %s', (filter, list, check, state) =>
		expect(tableState(filter, list, check)).toBe(state)
	);
});
