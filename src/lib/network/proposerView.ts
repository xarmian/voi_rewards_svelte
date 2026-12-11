import type { DataState } from '$lib/ds/types';
import type { ProposerBlockRewardWeek } from '$lib/wallet/blockRewards';

export const PAGE_SIZE = 25;

export type ProposerFilter = 'all' | 'eligible' | 'ineligible';
export type RankedProposer = ProposerBlockRewardWeek & { rank: number };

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

/** A filtered view has no rows until eligibility is known. */
export function filterProposers(
	rows: RankedProposer[],
	filter: ProposerFilter,
	eligible: ReadonlySet<string> | undefined
): RankedProposer[] {
	if (filter === 'all') return rows;
	if (!eligible) return [];
	return rows.filter((row) => eligible.has(row.proposer) === (filter === 'eligible'));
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
