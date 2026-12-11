import type { Column, SortState } from '$lib/ds/DataTable/types';
import { sortRows } from '$lib/ds/DataTable/sort';
import type { DataState } from '$lib/ds/types';
import { comma } from '$lib/ds/format';
import type { ProposerBlockRewardWeek } from '$lib/wallet/blockRewards';

export const PAGE_SIZE = 25;

export type ProposerFilter = 'all' | 'eligible' | 'ineligible';
export type RankedProposer = ProposerBlockRewardWeek & { rank: number };
/** A ranked row with the names shown for it. */
export type ListedProposer = RankedProposer & { name?: string; nickname?: string };
export type ProposerChoices = {
	filter: ProposerFilter;
	eligible: ReadonlySet<string> | undefined;
	favouritesOnly: boolean;
	favourites: readonly string[];
	query: string;
};

export function chosenFilter(value: string | null): ProposerFilter {
	return value === 'eligible' || value === 'ineligible' ? value : 'all';
}

/** The 1-based page asked for, or 1; pageOf clamps one past the end. */
export function chosenPage(value: string | null): number {
	return value !== null && /^\d+$/.test(value) ? Math.max(1, Number(value)) : 1;
}

/** The address after a choice. Another week or filter is another list, so it starts at page 1. */
export function proposersUrl(
	url: URL,
	change: { epoch: string } | { show: ProposerFilter } | { page: number }
): URL {
	const next = new URL(url);
	const params = next.searchParams;
	params.delete('page');
	if ('epoch' in change) params.set('epoch', change.epoch);
	else if ('page' in change) {
		if (change.page > 1) params.set('page', String(change.page));
	} else if (change.show === 'all') params.delete('show');
	else params.set('show', change.show);
	return next;
}

/** Ranks come from the whole list, before any filter or page. */
export function rankProposers(rows: ProposerBlockRewardWeek[]): RankedProposer[] {
	return rows.map((row, index) => ({ ...row, rank: index + 1 }));
}

/**
 * A filtered view has no rows until eligibility is known. Favourites and the search
 * are applied to the same rows as the eligibility choice.
 */
export function filterProposers(
	rows: ListedProposer[],
	choices: ProposerChoices
): ListedProposer[] {
	const term = choices.query.trim().toLowerCase();
	return rows.filter((row) => {
		if (choices.filter !== 'all') {
			if (!choices.eligible) return false;
			if (choices.eligible.has(row.proposer) !== (choices.filter === 'eligible')) return false;
		}
		if (choices.favouritesOnly && !choices.favourites.includes(row.proposer)) return false;
		if (!term) return true;
		return [row.proposer, row.name, row.nickname].some(
			(value) => typeof value === 'string' && value.toLowerCase().includes(term)
		);
	});
}

export type ProposerSortKey = 'rank' | 'proposer' | 'blocks' | 'rewardedBlocks' | 'amount';
/** One definition of each sort value, for the page's columns and for sortProposers. */
export const proposerSortValue: Record<ProposerSortKey, (row: ListedProposer) => string | number> =
	{
		rank: (row) => row.rank,
		proposer: (row) => row.name ?? row.proposer,
		blocks: (row) => row.blocks,
		rewardedBlocks: (row) => row.rewardedBlocks,
		amount: (row) => row.amount
	};

export function sortProposers(
	rows: ListedProposer[],
	sort: SortState | undefined
): ListedProposer[] {
	if (!sort || !Object.hasOwn(proposerSortValue, sort.key)) return rows;
	const key = sort.key as ProposerSortKey;
	const column: Column<ListedProposer> = {
		key,
		header: key,
		priority: 1,
		sortValue: proposerSortValue[key]
	};
	return sortRows(rows, column, sort.dir);
}

export type ProposerTotals = {
	accounts: number;
	blocks: number;
	rewardedBlocks: number;
	amount: number;
};

/** Sums every row given, before paging; null when there are none. */
export function proposerTotals(rows: ListedProposer[]): ProposerTotals | null {
	if (!rows.length) return null;
	return rows.reduce(
		(totals, row) => ({
			accounts: totals.accounts + 1,
			blocks: totals.blocks + row.blocks,
			rewardedBlocks: totals.rewardedBlocks + row.rewardedBlocks,
			amount: totals.amount + row.amount
		}),
		{ accounts: 0, blocks: 0, rewardedBlocks: 0, amount: 0 }
	);
}

export function totalsLabel(accounts: number): string {
	return `Total (${comma(accounts)} ${accounts === 1 ? 'account' : 'accounts'})`;
}

/** One row's blocks as a percentage of every block in the week. */
export function blockShare(blocks: number, weekRows: { blocks: number }[]): number | null {
	const total = weekRows.reduce((sum, row) => sum + row.blocks, 0);
	return total > 0 && Number.isFinite(total) ? (blocks / total) * 100 : null;
}

function voiText(microVoi: number): string {
	const value = BigInt(Math.trunc(microVoi));
	const whole = value / 1_000_000n;
	const fraction = (value % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
	return `${whole}${fraction ? `.${fraction}` : ''}`;
}

/** The rows in their order, with raw counts and VOI as a plain decimal. */
export function proposersCSV(rows: ListedProposer[]): string {
	const lines = rows.map((row) =>
		[row.proposer, row.rank, row.blocks, row.rewardedBlocks, voiText(row.amount)].join(',')
	);
	return ['address,rank,blocks_proposed,blocks_rewarded,voi_earned', ...lines].join('\n');
}

export function proposersCSVFilename(epoch: number): string {
	return `block-proposers-epoch-${epoch}.csv`;
}

/** What the table shows: a filtered view also waits for, or fails with, eligibility. */
export function tableState(
	filter: ProposerFilter,
	proposers: DataState,
	eligibility: DataState
): DataState {
	if (filter === 'all' || (proposers !== 'ready' && proposers !== 'stale')) return proposers;
	return eligibility === 'loading' || eligibility === 'error' ? eligibility : proposers;
}

export function pageOf<T>(rows: T[], requested: number) {
	const total = rows.length;
	const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
	const page = Math.min(Math.max(1, requested), pages);
	const start = (page - 1) * PAGE_SIZE;
	const shown = rows.slice(start, start + PAGE_SIZE);
	return {
		page,
		pages,
		first: total ? start + 1 : 0,
		last: start + shown.length,
		total,
		rows: shown
	};
}

export function pageText({ first, last, total }: { first: number; last: number; total: number }) {
	if (!total) return '';
	if (total === 1) return 'Showing 1 of 1 proposer';
	return `Showing ${first}–${last} of ${total} proposers`;
}
