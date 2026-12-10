import { comma, MISSING } from '$lib/ds/format';
import { getTokensByEpoch } from '$lib/utils';
import type { NetworkBlockRewardWeek } from '$lib/wallet/blockRewards';
import {
	epochAt,
	epochRange,
	FIRST_BLOCK_REWARD_EPOCH,
	LAST_WEEKLY_REWARD_EPOCH
} from '../calendar';
import type { EpochResource } from './series';

export type AllWeeksRow = {
	epoch: number;
	/** The week's UTC date range, e.g. "Dec 2 – Dec 8, 2026". */
	label: string;
	/** VOI the weekly reward schedule allocates to the week. */
	allocated: number;
	/** VOI split among accounts; 'none' once weekly rewards ended, null when unavailable. */
	weeklyRewards: number | 'none' | null;
	/** VOI paid as real-time block rewards; null where the source has no data. */
	blockRewards: number | null;
	/** The current week, still in progress. */
	inProgress: boolean;
	/** Whether every day of block rewards is counted; null before block rewards started. */
	complete: boolean | null;
};

/** One row per epoch, oldest first, from epoch 1 to the one `now` falls in. */
export async function allWeeks(
	blockWeeks: NetworkBlockRewardWeek[],
	snapshot: EpochResource | null,
	now: Date
): Promise<AllWeeksRow[]> {
	const current = epochAt(now);
	const finalEpoch = snapshot?.finalEpoch ?? LAST_WEEKLY_REWARD_EPOCH;
	const weekly = new Map(snapshot?.rows.map((row) => [row.epoch, row.reward ?? null]));
	const block = new Map(blockWeeks.map((row) => [row.epoch, row]));
	return Promise.all(
		Array.from({ length: Math.max(0, current) }, async (_, index) => {
			const epoch = index + 1;
			const paid = epoch < FIRST_BLOCK_REWARD_EPOCH ? undefined : block.get(epoch);
			return {
				epoch,
				label: epochRange(epoch).label,
				allocated: await getTokensByEpoch(epoch),
				weeklyRewards: epoch > finalEpoch ? ('none' as const) : (weekly.get(epoch) ?? null),
				blockRewards: paid ? paid.amount / 1e6 : null,
				inProgress: epoch === current,
				complete: epoch < FIRST_BLOCK_REWARD_EPOCH ? null : paid?.daysCounted === 7
			};
		})
	);
}

/** The block rewards line: a gap for every week that is partial, incomplete or has no data. */
export function blockRewardPoints(rows: AllWeeksRow[]): { x: number; y: number }[] {
	return rows.map((row) => ({
		x: row.epoch,
		y: row.complete && !row.inProgress && row.blockRewards !== null ? row.blockRewards : NaN
	}));
}

export const ALL_WEEKS_COLUMNS = [
	'Epoch and week (UTC)',
	'Allocated (VOI)',
	'Weekly rewards paid (VOI)',
	'Block rewards paid (VOI)'
];

const weekText = (row: AllWeeksRow) =>
	row.inProgress
		? `${row.label} (in progress)`
		: row.complete === false
			? `${row.label} (some days missing)`
			: row.label;

/** The epoch a table row starts with. */
export const rowEpoch = (row: (string | number)[]) => parseInt(String(row[0]), 10);

/** Table rows, newest first. "None" is a kind of reward not paid that week, not missing data. */
export function allWeeksTable(rows: AllWeeksRow[]): (string | number)[][] {
	return rows
		.toReversed()
		.map((row) => [
			`${row.epoch}: ${weekText(row)}`,
			comma(row.allocated),
			row.weeklyRewards === 'none'
				? 'None'
				: row.weeklyRewards === null
					? MISSING
					: comma(row.weeklyRewards),
			row.epoch < FIRST_BLOCK_REWARD_EPOCH ? 'None' : comma(row.blockRewards)
		]);
}
