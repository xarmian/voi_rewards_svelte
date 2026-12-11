import { describe, expect, it } from 'vitest';
import type { Column } from '$lib/ds/DataTable/types';
import { sortRows } from '$lib/ds/DataTable/sort';
import type { ProposerBlockRewardWeek } from '$lib/wallet/blockRewards';
import {
	blockShare,
	filterProposers,
	proposerTotals,
	proposersCSV,
	proposersCSVFilename,
	rankProposers,
	sortProposers,
	totalsLabel,
	type RankedProposer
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

const proposerColumns: Record<string, Column<RankedProposer>> = {
	rank: { key: 'rank', header: 'Rank', priority: 1, sortValue: (r) => r.rank },
	proposer: {
		key: 'proposer',
		header: 'Proposer',
		priority: 1,
		sortValue: (r) => r.name ?? r.proposer
	},
	blocks: { key: 'blocks', header: 'Blocks', priority: 1, sortValue: (r) => r.blocks },
	rewardedBlocks: {
		key: 'rewardedBlocks',
		header: 'Rewarded',
		priority: 1,
		sortValue: (r) => r.rewardedBlocks
	},
	amount: { key: 'amount', header: 'VOI', priority: 1, sortValue: (r) => r.amount }
};

describe('filtering the proposer list', () => {
	it('matches part of the address, name or nickname, ignoring case and outer spaces', () => {
		const addresses = (query: string) =>
			filterProposers(week, { query }).map((item) => item.proposer);
		expect(addresses('aaaa')).toEqual([A]);
		expect(addresses('  BETA.VOI ')).toEqual([B]);
		expect(addresses('GAMMA node')).toEqual([C]);
		expect(addresses('')).toEqual([A, B, C, D]);
		expect(addresses('   ')).toEqual([A, B, C, D]);
	});
	it('keeps each rank from the whole week', () => {
		expect(filterProposers(week, { query: 'node' }).map((item) => item.rank)).toEqual([1, 3]);
	});
	it('shows only favourites when asked, and repeats the query', () => {
		const favourites = [A, C];
		expect(filterProposers(week, { favourites }).map((item) => item.proposer)).toEqual([A, C]);
		expect(
			filterProposers(week, { favourites, favouritesOnly: true }).map((item) => item.proposer)
		).toEqual([A, C]);
		expect(
			filterProposers(week, { favourites, favouritesOnly: true, query: 'gamma' }).map(
				(item) => item.proposer
			)
		).toEqual([C]);
		expect(filterProposers(week, { favourites: [] }).map((item) => item.proposer)).toEqual([
			A,
			B,
			C,
			D
		]);
		expect(filterProposers(week, { favourites: [], favouritesOnly: true })).toEqual([]);
	});
	it('combines eligibility, favourites and the query', () => {
		const eligible = new Set([A, C, D]);
		const options = { filter: 'eligible' as const, eligible, favourites: [A, C], query: 'a' };
		expect(filterProposers(week, options).map((item) => item.proposer)).toEqual([A, C]);
	});
	it('never returns rows for an eligibility filter while eligibility is unknown', () => {
		expect(filterProposers(week, { filter: 'eligible', query: 'alpha' })).toEqual([]);
		expect(filterProposers(week, { filter: 'ineligible', favourites: [A] })).toEqual([]);
		expect(filterProposers(week, { filter: 'all', query: 'alpha' })).toHaveLength(1);
	});
	it('keeps the earlier positional call', () => {
		const eligible = new Set([B, D]);
		expect(filterProposers(week, 'eligible', eligible).map((item) => item.proposer)).toEqual([
			B,
			D
		]);
		expect(filterProposers(week, 'ineligible', eligible).map((item) => item.proposer)).toEqual([
			A,
			C
		]);
	});
});

describe('sorting the proposer list', () => {
	it.each(['rank', 'proposer', 'blocks', 'rewardedBlocks', 'amount'])(
		'sorts by %s like DataTable in both directions',
		(key) => {
			for (const dir of ['asc', 'desc'] as const) {
				expect(sortProposers(week, { key, dir })).toEqual(
					sortRows(week, proposerColumns[key], dir)
				);
			}
		}
	);
	it('orders the proposer by its name, with the address as the fallback', () => {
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
	it('leaves the list in rank order without a sort', () => {
		expect(sortProposers(week, null).map((r) => r.rank)).toEqual([1, 2, 3, 4]);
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
		const totals = proposerTotals(filterProposers(many, { query: 'P' }));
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
		expect(totalsLabel(one)).toBe('Total (1 account)');
		const many = proposerTotals(rankProposers([row(A), row(B)]))!;
		expect(totalsLabel(many)).toBe('Total (2 accounts)');
		const hundred = proposerTotals(rankProposers([row(A)]))!;
		hundred.accounts = 112;
		expect(totalsLabel(hundred)).toBe('Total (112 accounts)');
	});
});

describe('share of the week', () => {
	it('is a percentage of every row in the week', () => {
		expect(blockShare(week[0], week)).toBe(50);
		expect(blockShare(week[1], week)).toBe(30);
		expect(blockShare(week[2], week)).toBe(15);
		expect(blockShare(week[3], week)).toBe(5);
	});
	it('is null when the week has no blocks', () => {
		expect(blockShare(row(A, { blocks: 0 }), [])).toBeNull();
		expect(blockShare(row(A, { blocks: 0 }), [row(B, { blocks: 0 })])).toBeNull();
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
		expect(proposersCSVFilename('109')).toBe('block-proposers-epoch-109.csv');
	});
});
