import { comma } from '$lib/ds/format';
import { getTokensByEpoch } from '$lib/utils';
import type { NetworkBlockRewardWeek } from '$lib/wallet/blockRewards';
import { epochAt, epochRange, GO_LIVE_EPOCH, weekText } from '../calendar';
import type { EpochResource } from './series';

export type AllWeeksRow = {
	epoch: number;
	/** The week's UTC date range, e.g. "Dec 2 – Dec 8, 2026". */
	label: string;
	/** VOI the weekly reward schedule allocates to the week. */
	allocated: number;
	/** VOI paid; null where the source has no data. */
	paid: number | null;
	/** The weekly distribution before go-live, real-time block rewards from then on. */
	paidBy: 'weekly' | 'block';
	/** The current week, still in progress. */
	inProgress: boolean;
	/** Whether every day of block rewards is counted; null before go-live. */
	complete: boolean | null;
};

/** One row per epoch, oldest first, from epoch 1 to the one `now` falls in. */
export async function allWeeks(
	blockWeeks: NetworkBlockRewardWeek[],
	snapshot: EpochResource | null,
	now: Date
): Promise<AllWeeksRow[]> {
	const current = epochAt(now);
	const weekly = new Map(snapshot?.rows.map((row) => [row.epoch, row.reward ?? null]));
	const block = new Map(blockWeeks.map((row) => [row.epoch, row]));
	return Promise.all(
		Array.from({ length: Math.max(0, current) }, async (_, index) => {
			const epoch = index + 1;
			const week = {
				epoch,
				label: epochRange(epoch).label,
				allocated: await getTokensByEpoch(epoch),
				inProgress: epoch === current
			};
			// Block rewards before go-live were a test on top of the weekly distribution.
			if (epoch < GO_LIVE_EPOCH)
				return {
					...week,
					paid: weekly.get(epoch) ?? null,
					paidBy: 'weekly' as const,
					complete: null
				};
			const paid = block.get(epoch);
			return {
				...week,
				paid: paid ? paid.amount / 1e6 : null,
				paidBy: 'block' as const,
				complete: paid?.daysCounted === 7
			};
		})
	);
}

/** One kind's paid line: a gap for every week that is partial, incomplete or has no data. */
export function paidPoints(
	rows: AllWeeksRow[],
	paidBy: AllWeeksRow['paidBy']
): { x: number; y: number }[] {
	return rows
		.filter((row) => row.paidBy === paidBy)
		.map((row) => ({
			x: row.epoch,
			y: row.complete === false || row.inProgress ? NaN : (row.paid ?? NaN)
		}));
}

export const ALL_WEEKS_COLUMNS = [
	'Epoch and week (UTC)',
	'Allocated (VOI)',
	'Paid (VOI)',
	'Paid by'
];

/** The epoch a table row starts with. */
export const rowEpoch = (row: (string | number)[]) => parseInt(String(row[0]), 10);

/** Table rows, newest first. */
export function allWeeksTable(rows: AllWeeksRow[]): (string | number)[][] {
	return rows
		.toReversed()
		.map((row) => [
			`${row.epoch}: ${weekText(row, row.complete === false)}`,
			comma(row.allocated),
			comma(row.paid),
			row.paidBy === 'weekly' ? 'Weekly distribution' : 'Block rewards'
		]);
}
