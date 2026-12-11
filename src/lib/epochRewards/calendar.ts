import { getTokensByEpoch } from '$lib/utils';

// Epoch weeks start Wednesday 00:00 UTC; epoch 1 started 2024-10-30.
export const FIRST_EPOCH = Date.UTC(2024, 9, 30);
/** Real-time block rewards have paid since this epoch's week. */
export const FIRST_BLOCK_REWARD_EPOCH = 104;
/** The last epoch whose allocation was split among accounts; later weeks pay block rewards only. */
export const LAST_WEEKLY_REWARD_EPOCH = 110;
/** The first epoch paid by real-time block rewards alone; allocated vs paid is compared from here. */
export const GO_LIVE_EPOCH = LAST_WEEKLY_REWARD_EPOCH + 1;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const monthDay = new Intl.DateTimeFormat('en-US', {
	month: 'short',
	day: 'numeric',
	timeZone: 'UTC'
});

export function epochAt(date: Date): number {
	return Math.floor((date.getTime() - FIRST_EPOCH) / WEEK_MS) + 1;
}

export function epochRange(epoch: number): { start: Date; end: Date; id: string; label: string } {
	const start = new Date(FIRST_EPOCH + (epoch - 1) * WEEK_MS);
	const end = new Date(start.getTime() + WEEK_MS - 1);
	const startYear =
		start.getUTCFullYear() !== end.getUTCFullYear() ? `, ${start.getUTCFullYear()}` : '';
	const idDate = (date: Date) => date.toISOString().slice(0, 10).replaceAll('-', '');
	return {
		start,
		end,
		id: `${idDate(start)}-${idDate(end)}`,
		label: `${monthDay.format(start)}${startYear} – ${monthDay.format(end)}, ${end.getUTCFullYear()}`
	};
}

export type BlockRewardWeek = {
	epoch: number;
	/** The week's UTC date range, e.g. "Dec 2 – Dec 8, 2026". */
	label: string;
	/** The current week, still in progress. */
	inProgress: boolean;
	/** The weekly allocation was also paid for this week. */
	weeklyRewards: boolean;
};

/** Every week with real-time block rewards, newest first: the current one back to the first. */
export function blockRewardWeeks(now: Date): BlockRewardWeek[] {
	const current = Math.max(FIRST_BLOCK_REWARD_EPOCH, epochAt(now));
	return Array.from({ length: current - FIRST_BLOCK_REWARD_EPOCH + 1 }, (_, index) => {
		const epoch = current - index;
		return {
			epoch,
			label: epochRange(epoch).label,
			inProgress: index === 0,
			weeklyRewards: epoch <= LAST_WEEKLY_REWARD_EPOCH
		};
	});
}

/** The week an `epoch` URL parameter names, or the current week when it names none of them. */
export function chosenWeek(weeks: BlockRewardWeek[], param: string | null): BlockRewardWeek {
	return weeks.find((week) => String(week.epoch) === param) ?? weeks[0];
}

export type RewardWeek = {
	epoch: number;
	id: string;
	/** The week's UTC date range, e.g. "Dec 2 – Dec 8, 2026". */
	label: string;
	/** The current week, still in progress. */
	inProgress: boolean;
	count: number;
	/** Micro-VOI. */
	amount: number;
};

/**
 * The current week and every earlier week that starts inside the window, newest first.
 * A window of `days` covers today plus the `days - 1` UTC days before it, so its start is
 * worked out from `now`, not from the rows returned.
 */
function windowWeeks(now: Date, days: number): { epoch: number; inProgress: boolean }[] {
	if (!Number.isFinite(now.getTime())) return [];
	const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
	const windowStart = today - (days - 1) * DAY_MS;
	const current = epochAt(now);
	const weeks = [{ epoch: current, inProgress: true }];
	for (let epoch = current - 1; epochRange(epoch).start.getTime() >= windowStart; epoch--)
		weeks.push({ epoch, inProgress: false });
	return weeks;
}

const epochOfDay = (day: string) => epochAt(new Date(`${day}T00:00:00Z`));

/**
 * Daily reward rows summed into epoch weeks, newest first: the current week (in progress) and
 * each earlier week wholly inside the `days` window. A week only partly covered is dropped.
 * Weeks with no rows show zero; with no reward in any row there are no weeks at all.
 */
export function rewardWeeks(
	rows: { day: string; count: number; amount: number }[],
	{ now, days }: { now: Date; days: number }
): RewardWeek[] {
	if (!rows.some((row) => row.count > 0 || row.amount > 0)) return [];
	return windowWeeks(now, days).map(({ epoch, inProgress }) => {
		const { id, label } = epochRange(epoch);
		const inWeek = rows.filter((row) => epochOfDay(row.day) === epoch);
		return {
			epoch,
			id,
			label,
			inProgress,
			count: inWeek.reduce((sum, row) => sum + row.count, 0),
			amount: inWeek.reduce((sum, row) => sum + row.amount, 0)
		};
	});
}

/** A week's date range with what sets it apart, e.g. "Dec 9 – Dec 15, 2026 (go-live week)". */
export function weekText(
	{ epoch, label, inProgress }: { epoch: number; label: string; inProgress: boolean },
	daysMissing = false
): string {
	const notes = [];
	if (epoch === GO_LIVE_EPOCH) notes.push('go-live week');
	if (inProgress) notes.push('in progress');
	else if (daysMissing) notes.push('some days missing');
	return notes.length ? `${label} (${notes.join(', ')})` : label;
}

export type AllocatedVsPaidWeek = {
	epoch: number;
	id: string;
	label: string;
	inProgress: boolean;
	/** VOI the weekly reward schedule allocates to the week. */
	allocated: number;
	/** VOI paid: the whole allocation before go-live, real-time block rewards from then on. */
	paid: number;
	/** Paid as a percent of allocated; null for a block rewards week still in progress. */
	percent: number | null;
	/** The weekly distribution paid the whole allocation. */
	paidInFull: boolean;
};

/**
 * The current week (in progress) and up to `weeks` complete weeks wholly inside the `days`
 * window, newest first, each with its allocation and what was paid. Block rewards before go-live
 * were a test on top of the weekly distribution and are not counted.
 */
export async function allocatedVsPaid(
	networkDays: { day: string; amount: number }[],
	{ now, days, weeks }: { now: Date; days: number; weeks: number }
): Promise<AllocatedVsPaidWeek[]> {
	const shown = windowWeeks(now, days).slice(0, weeks + 1);
	return Promise.all(
		shown.map(async ({ epoch, inProgress }) => {
			const { id, label } = epochRange(epoch);
			const allocated = await getTokensByEpoch(epoch);
			const week = { epoch, id, label, inProgress, allocated };
			if (epoch < GO_LIVE_EPOCH)
				return { ...week, paid: allocated, percent: 100, paidInFull: true };
			const paid =
				networkDays
					.filter((row) => epochOfDay(row.day) === epoch)
					.reduce((sum, row) => sum + row.amount, 0) / 1e6;
			return {
				...week,
				paid,
				percent: inProgress || allocated <= 0 ? null : (paid / allocated) * 100,
				paidInFull: false
			};
		})
	);
}
