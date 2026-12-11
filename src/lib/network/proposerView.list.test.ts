import { describe, expect, it } from 'vitest';
import { sortRows } from '$lib/ds/DataTable/sort';
import type { ProposerBlockRewardWeek } from '$lib/wallet/blockRewards';
import {
	blockShare,
	filterProposers,
	proposerSortValue,
	proposerTotals,
	proposersCSV,
	proposersCSVFilename,
	rankProposers,
	sortProposers,
	totalsLabel,
	type ProposerChoices,
	type ProposerSortKey
} from './proposerView';

const A = 'A'.repeat(58);
const B = 'B'.repeat(58);
const C = 'C'.repeat(58);
const D = 'D'.repeat(58);

type SourceRow = ProposerBlockRewardWeek & { name?: string; nickname?: string };

const row = (proposer: string, over: Partial<SourceRow> = {}): SourceRow => ({
	proposer,
	blocks: 10,
	rewardedBlocks: 8,
	amount: 2_500_000,
	daysCounted: 7,
	...over
});

const week = rankProposers([
	row(A, {
		name: 'alpha.voi',
		nickname: 'Alpha node',
		blocks: 50,
		rewardedBlocks: 40,
		amount: 4_000_000
	}),
	row(B, { name: 'beta.voi', blocks: 30, rewardedBlocks: 20, amount: 3_000_000 }),
	row(C, {
		nickname: 'gamma node',
		blocks: 15,
		rewardedBlocks: 10,
		amount: 2_000_000
	}),
	row(D, { blocks: 5, rewardedBlocks: 5, amount: 1_000_000 })
]);

const choices = (over: Partial<ProposerChoices> = {}): ProposerChoices => ({
	filter: 'all',
	eligible: undefined,
	favouritesOnly: false,
	favourites: [],
	query: '',
	...over
});

const addresses = (over: Partial<ProposerChoices> = {}) =>
	filterProposers(week, choices(over)).map((item) => item.proposer);

describe('filtering the proposer list', () => {
	it('matches part of the address, name or nickname, ignoring case and outer spaces', () => {
		expect(addresses({ query: 'aaaa' })).toEqual([A]);
		expect(addresses({ query: '  BETA.VOI ' })).toEqual([B]);
		expect(addresses({ query: 'GAMMA node' })).toEqual([C]);
		expect(addresses({ query: '' })).toEqual([A, B, C, D]);
		expect(addresses({ query: '   ' })).toEqual([A, B, C, D]);
	});
	it('keeps each rank from the whole week', () => {
		expect(filterProposers(week, choices({ query: 'node' })).map((item) => item.rank)).toEqual([
			1, 3
		]);
	});
	it('leaves the list whole when favourites are present but not chosen', () => {
		expect(addresses({ favourites: [A, C] })).toEqual([A, B, C, D]);
		expect(addresses({ favourites: [A, C], favouritesOnly: false })).toEqual([A, B, C, D]);
	});
	it('shows only favourites when asked, and repeats the query', () => {
		const favourites = [A, C];
		expect(addresses({ favourites, favouritesOnly: true })).toEqual([A, C]);
		expect(addresses({ favourites, favouritesOnly: true, query: 'gamma' })).toEqual([C]);
		expect(addresses({ favourites: [], favouritesOnly: true })).toEqual([]);
	});
	it('combines eligibility, favourites and the query', () => {
		const eligible = new Set([A, C, D]);
		expect(
			addresses({
				filter: 'eligible',
				eligible,
				favourites: [A, C],
				favouritesOnly: true,
				query: 'a'
			})
		).toEqual([A, C]);
	});
	it('never returns rows for an eligibility filter while eligibility is unknown', () => {
		expect(addresses({ filter: 'eligible', query: 'alpha' })).toEqual([]);
		expect(addresses({ filter: 'ineligible', favourites: [A], favouritesOnly: true })).toEqual([]);
		expect(addresses({ filter: 'all', query: 'alpha' })).toHaveLength(1);
	});
});

describe('sorting the proposer list', () => {
	const keys: ProposerSortKey[] = ['rank', 'proposer', 'blocks', 'rewardedBlocks', 'amount'];

	it.each(keys)('sorts by %s like DataTable in both directions', (key) => {
		for (const dir of ['asc', 'desc'] as const) {
			expect(sortProposers(week, { key, dir })).toEqual(
				sortRows(week, { key, header: key, priority: 1, sortValue: proposerSortValue[key] }, dir)
			);
		}
	});
	it('names the proposer column by its name, with the address as the fallback', () => {
		expect(proposerSortValue.proposer(week[0])).toBe('alpha.voi');
		expect(proposerSortValue.proposer(week[3])).toBe(D);
		expect(sortProposers(week, { key: 'proposer', dir: 'asc' }).map((r) => r.proposer)).toEqual([
			A,
			B,
			C,
			D
		]);
	});
	it('keeps rank order for ties, whichever direction', () => {
		const tied = rankProposers([row(A), row(B), row(C)]);
		expect(sortProposers(tied, { key: 'blocks', dir: 'asc' }).map((r) => r.rank)).toEqual([
			1, 2, 3
		]);
		expect(sortProposers(tied, { key: 'blocks', dir: 'desc' }).map((r) => r.rank)).toEqual([
			1, 2, 3
		]);
	});
	it('keeps the given order without a sort or with a key that is not sortable', () => {
		const shuffled = [week[2], week[0], week[3], week[1]];
		expect(sortProposers(shuffled, undefined)).toEqual(shuffled);
		expect(sortProposers(shuffled, { key: 'nope', dir: 'asc' })).toEqual(shuffled);
		expect(sortProposers(shuffled, { key: 'constructor', dir: 'desc' })).toEqual(shuffled);
	});
	it('does not change any rank', () => {
		expect(sortProposers(week, { key: 'amount', dir: 'asc' }).map((r) => r.rank)).toEqual([
			4, 3, 2, 1
		]);
	});
});

describe('totals', () => {
	it('covers every filtered row, including rows beyond the first page', () => {
		const many = rankProposers(
			Array.from({ length: 112 }, (_, i) =>
				row(`P${String(i + 1).padStart(57, '0')}`, {
					blocks: i + 1,
					rewardedBlocks: i + 2,
					amount: (i + 1) * 1_000_000
				})
			)
		);
		const totals = proposerTotals(filterProposers(many, choices({ query: 'P' })));
		expect(totals).toEqual({
			accounts: 112,
			blocks: (112 * 113) / 2,
			rewardedBlocks: (112 * 113) / 2 + 112,
			amount: ((112 * 113) / 2) * 1_000_000
		});
	});
	it('is null for no rows and labels one or many accounts', () => {
		expect(proposerTotals([])).toBeNull();
		const one = proposerTotals(rankProposers([row(A)]))!;
		expect(totalsLabel(one.accounts)).toBe('Total (1 account)');
		expect(totalsLabel(2)).toBe('Total (2 accounts)');
		expect(totalsLabel(112)).toBe('Total (112 accounts)');
		expect(totalsLabel(1_234)).toBe('Total (1,234 accounts)');
	});
});

describe('share of the week', () => {
	it('is a percentage of every row in the week', () => {
		expect(blockShare(week[0].blocks, week)).toBe(50);
		expect(blockShare(week[1].blocks, week)).toBe(30);
		expect(blockShare(week[2].blocks, week)).toBe(15);
		expect(blockShare(week[3].blocks, week)).toBe(5);
	});
	it('is null when the week has no blocks', () => {
		expect(blockShare(0, [])).toBeNull();
		expect(blockShare(0, [row(B, { blocks: 0 })])).toBeNull();
	});
});

describe('CSV export', () => {
	it('writes the rows in their order with plain numbers and no names', () => {
		const csv = proposersCSV([
			{ ...week[0], name: 'alpha.voi', nickname: 'Alpha node' },
			{ ...week[3], amount: 1 }
		]);
		expect(csv).toBe(
			[
				'address,rank,blocks_proposed,blocks_rewarded,voi_earned',
				`${A},1,50,40,4`,
				`${D},4,5,5,0.000001`
			].join('\n')
		);
		expect(csv).not.toContain('alpha.voi');
		expect(csv).not.toContain('Alpha node');
	});
	it('writes large VOI amounts without exponent notation or lost precision', () => {
		const csv = proposersCSV([
			{ ...week[0], amount: 1_234_567_890_123_456 },
			{ ...week[1], amount: 1_000_000_000_000_000 }
		]);
		expect(csv).toContain(`${A},1,50,40,1234567890.123456`);
		expect(csv).toContain(`${B},2,30,20,1000000000`);
		expect(csv).not.toMatch(/[eE][+-]?\d/);
	});
	it('has only the header for no rows', () => {
		expect(proposersCSV([])).toBe('address,rank,blocks_proposed,blocks_rewarded,voi_earned');
	});
	it('names the file after the week', () => {
		expect(proposersCSVFilename(110)).toBe('block-proposers-epoch-110.csv');
		expect(proposersCSVFilename(109)).toBe('block-proposers-epoch-109.csv');
	});
});
