import type { Column, SortState } from '$lib/ds/DataTable/types';
import { sortRows } from '$lib/ds/DataTable/sort';
import type { DataState } from '$lib/ds/types';
import type { ProposerBlockRewardWeek } from '$lib/wallet/blockRewards';

export const PAGE_SIZE = 25;

export type ProposerFilter = 'all' | 'eligible' | 'ineligible';
export type ProposerSource = ProposerBlockRewardWeek & {
	name?: string | null;
	nickname?: string | null;
};
export type RankedProposer = ProposerSource & { rank: number };
export type ProposerFilterOptions = {
	filter?: ProposerFilter;
	show?: ProposerFilter | 'favourites';
	eligible?: ReadonlySet<string> | null;
	eligibility?: ReadonlySet<string> | null;
	favourites?: readonly string[] | ReadonlySet<string> | null;
	favorites?: readonly string[] | ReadonlySet<string> | null;
	favouritesOnly?: boolean;
	favoritesOnly?: boolean;
	onlyFavourites?: boolean;
	onlyFavorites?: boolean;
	query?: string;
	search?: string;
};
export type ProposerSort = Pick<SortState, 'key' | 'dir'> | string | null | undefined;
export type ProposerTotals = {
	accounts: number;
	blocks: number;
	rewardedBlocks: number;
	amount: number;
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
export function rankProposers(rows: ProposerSource[]): RankedProposer[] {
	return rows.map((row, index) => ({ ...row, rank: index + 1 }));
}

const contains = (values: readonly string[] | ReadonlySet<string>, address: string): boolean =>
	'has' in values ? values.has(address) : values.includes(address);

const countOf = (values: readonly string[] | ReadonlySet<string>): number =>
	'size' in values ? values.size : values.length;

/** Matches any part of the address, the enVoi name or the nickname. */
export function filterProposer(
	row: Pick<ProposerSource, 'proposer' | 'name' | 'nickname'>,
	query: string
): boolean {
	const term = query.trim().toLowerCase();
	if (!term) return true;
	return [row.proposer, row.name, row.nickname].some(
		(value) => typeof value === 'string' && value.toLowerCase().includes(term)
	);
}

type NormalizedFilter = {
	filter: ProposerFilter;
	eligible: ReadonlySet<string> | null;
	favourites: readonly string[] | ReadonlySet<string> | null;
	favouritesOnly: boolean;
	query: string;
};

function normalizeFilter(
	filter: ProposerFilter | ProposerFilterOptions | null | undefined,
	eligible: ReadonlySet<string> | ProposerFilterOptions | null | undefined,
	fourth: unknown,
	fifth: unknown
): NormalizedFilter {
	const options: ProposerFilterOptions = filter && typeof filter === 'object' ? filter : {};
	const third =
		eligible && typeof eligible === 'object' && !('has' in eligible)
			? (eligible as ProposerFilterOptions)
			: null;
	const eligibleSet = third
		? (third.eligible ?? third.eligibility ?? null)
		: (eligible as ReadonlySet<string> | null | undefined);
	const chosen = typeof filter === 'string' ? filter : 'all';
	const shown = options.show;
	let filterValue: ProposerFilter =
		options.filter ?? (shown === 'favourites' ? 'all' : shown) ?? chosen;
	let query = options.query ?? options.search ?? '';
	let favourites = options.favourites ?? options.favorites ?? null;
	let favouritesOnly =
		options.favouritesOnly ??
		options.favoritesOnly ??
		options.onlyFavourites ??
		options.onlyFavorites ??
		(shown === 'favourites' ? true : undefined);

	if (third) {
		query = third.query ?? third.search ?? query;
		favourites = third.favourites ?? third.favorites ?? favourites;
		favouritesOnly =
			third.favouritesOnly ??
			third.favoritesOnly ??
			third.onlyFavourites ??
			third.onlyFavorites ??
			(third.show === 'favourites' ? true : undefined) ??
			favouritesOnly;
		filterValue = third.filter ?? (third.show === 'favourites' ? 'all' : third.show) ?? filterValue;
	}

	if (fourth !== undefined) {
		if (typeof fourth === 'string') query = fourth;
		else if (Array.isArray(fourth) || (fourth && typeof fourth === 'object' && 'has' in fourth))
			favourites = fourth as readonly string[] | ReadonlySet<string>;
		else if (fourth && typeof fourth === 'object') {
			const extra = fourth as ProposerFilterOptions;
			query = extra.query ?? extra.search ?? query;
			favourites = extra.favourites ?? extra.favorites ?? favourites;
			favouritesOnly =
				extra.favouritesOnly ??
				extra.favoritesOnly ??
				extra.onlyFavourites ??
				extra.onlyFavorites ??
				(extra.show === 'favourites' ? true : undefined);
			filterValue =
				extra.filter ?? (extra.show === 'favourites' ? 'all' : extra.show) ?? filterValue;
		}
	}
	if (typeof fifth === 'string') query = fifth;
	else if (Array.isArray(fifth) || (fifth && typeof fifth === 'object' && 'has' in fifth))
		favourites = fifth as readonly string[] | ReadonlySet<string>;
	else if (typeof fifth === 'boolean') favouritesOnly = fifth;

	const active = favouritesOnly ?? (favourites !== null && countOf(favourites) > 0);

	if (shown === 'favourites') filterValue = options.filter ?? 'all';
	return {
		filter: filterValue,
		eligible: options.eligible ?? options.eligibility ?? eligibleSet ?? null,
		favourites,
		favouritesOnly: active,
		query
	};
}

/**
 * A filtered view has no rows until eligibility is known. Favourites and the search
 * are applied to the same rows as the eligibility choice.
 */
export function filterProposers<R extends ProposerSource>(
	rows: R[],
	filter?: ProposerFilter | ProposerFilterOptions | null,
	eligible?: ReadonlySet<string> | ProposerFilterOptions | null,
	fourth?: unknown,
	fifth?: unknown
): R[] {
	const options = normalizeFilter(filter, eligible, fourth, fifth);
	return rows.filter((row) => {
		if (options.filter !== 'all') {
			if (!options.eligible) return false;
			if (options.eligible.has(row.proposer) !== (options.filter === 'eligible')) return false;
		}
		if (options.favouritesOnly) {
			if (!options.favourites) return false;
			if (!contains(options.favourites, row.proposer)) return false;
		}
		return filterProposer(row, options.query);
	});
}

export const filterProposerRows = filterProposers;
export const filterRows = filterProposers;

const sortValue = (row: RankedProposer) => row.name ?? row.proposer;
const sortColumns: Record<string, Column<RankedProposer>> = {
	rank: { key: 'rank', header: 'Rank', priority: 1, sortValue: (row) => row.rank },
	proposer: { key: 'proposer', header: 'Proposer', priority: 1, sortValue },
	blocks: { key: 'blocks', header: 'Blocks proposed', priority: 1, sortValue: (row) => row.blocks },
	rewardedBlocks: {
		key: 'rewardedBlocks',
		header: 'Blocks rewarded',
		priority: 1,
		sortValue: (row) => row.rewardedBlocks
	},
	amount: { key: 'amount', header: 'VOI earned', priority: 1, sortValue: (row) => row.amount }
};
const sortAliases: Record<string, string> = {
	rank: 'rank',
	proposer: 'proposer',
	proposerName: 'proposer',
	name: 'proposer',
	address: 'proposer',
	blocks: 'blocks',
	proposed: 'blocks',
	blocksProposed: 'blocks',
	blocks_proposed: 'blocks',
	rewarded: 'rewardedBlocks',
	rewardedBlocks: 'rewardedBlocks',
	blocksRewarded: 'rewardedBlocks',
	rewarded_blocks: 'rewardedBlocks',
	blocks_rewarded: 'rewardedBlocks',
	amount: 'amount',
	voi: 'amount',
	earned: 'amount',
	voiEarned: 'amount',
	voi_earned: 'amount'
};

/** The same ordering DataTable gives the matching column; no sort keeps rank order. */
export function sortProposers(
	rows: RankedProposer[],
	sort?: ProposerSort,
	dir?: SortState['dir']
): RankedProposer[] {
	const choice = typeof sort === 'string' ? { key: sort, dir: dir ?? 'asc' } : (sort ?? null);
	const key = choice ? (sortAliases[choice.key] ?? 'rank') : 'rank';
	return sortRows(rows, sortColumns[key] ?? sortColumns.rank, choice?.dir ?? 'asc');
}

export const sortProposerRows = sortProposers;

/** Sums every row given, before paging; null when there are none. */
export function proposerTotals(rows: readonly ProposerBlockRewardWeek[]): ProposerTotals | null {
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

export function totalsLabel(
	totals: ProposerTotals | { accounts: number } | number | null | undefined
): string {
	const accounts = typeof totals === 'number' ? totals : totals?.accounts;
	if (accounts === undefined) return '';
	return `Total (${accounts} ${accounts === 1 ? 'account' : 'accounts'})`;
}

export const proposerTotalsLabel = totalsLabel;
export const totalLabel = totalsLabel;
export const totals = proposerTotals;

/** One row's blocks as a percentage of every block in the week. */
export function blockShare(
	rowOrRows: { blocks: number } | readonly { blocks: number }[],
	rowsOrRow?: { blocks: number } | readonly { blocks: number }[]
): number | null {
	const row = Array.isArray(rowOrRows) ? rowsOrRow : rowOrRows;
	const rows = Array.isArray(rowOrRows) ? rowOrRows : rowsOrRow;
	if (!row || !rows || Array.isArray(row)) return null;
	const target = row as { blocks: number };
	const total = (rows as readonly { blocks: number }[]).reduce((sum, item) => sum + item.blocks, 0);
	return total > 0 && Number.isFinite(total) ? (target.blocks / total) * 100 : null;
}

export const shareOfWeek = blockShare;
export const weekShare = blockShare;
export const proposerShare = blockShare;
export const sharePercent = blockShare;
export const share = blockShare;

function voiText(microVoi: number): string {
	if (!Number.isFinite(microVoi)) return '';
	const value = Math.trunc(microVoi);
	const sign = value < 0 ? '-' : '';
	const abs = BigInt(Math.abs(value));
	const whole = abs / 1_000_000n;
	const fraction = (abs % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
	return `${sign}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** The rows in their order, with raw counts and VOI as a plain decimal. */
export function proposersCSV(
	rows: readonly (ProposerBlockRewardWeek & { rank?: number })[]
): string {
	const lines = rows.map((row, index) =>
		[row.proposer, row.rank ?? index + 1, row.blocks, row.rewardedBlocks, voiText(row.amount)].join(
			','
		)
	);
	return ['address,rank,blocks_proposed,blocks_rewarded,voi_earned', ...lines].join('\n');
}

export const proposerCSV = proposersCSV;
export const proposersCsv = proposersCSV;

export function proposersCSVFilename(epoch: number | string): string {
	return `block-proposers-epoch-${epoch}.csv`;
}

export const proposersCsvFilename = proposersCSVFilename;
export const proposerCsvFilename = proposersCSVFilename;
export const proposersCsvName = proposersCSVFilename;
export const csvFilename = proposersCSVFilename;
export const csvFileName = proposersCSVFilename;
export const csvName = proposersCSVFilename;
export const fileName = proposersCSVFilename;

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
