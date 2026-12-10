import { describe, expect, it } from 'vitest';
import { getTokensByEpoch } from '$lib/utils';
import {
	allocatedVsPaid,
	blockRewardWeeks,
	chosenWeek,
	epochAt,
	epochRange,
	GO_LIVE_EPOCH,
	LAST_WEEKLY_REWARD_EPOCH,
	rewardWeeks,
	weekText
} from './calendar';

const at = (iso: string) => new Date(iso);
const day = (date: string, count: number, amount: number) => ({ day: date, count, amount });
const networkDay = (date: string, amount: number) => ({
	day: date,
	blocks: 30_000,
	rewardedBlocks: 1_000,
	amount,
	feesCollected: 0,
	lastRound: null
});

describe('epochAt and epochRange', () => {
	it('starts each week on Wednesday 00:00 UTC, so a Tuesday belongs to the earlier week', () => {
		expect(epochAt(at('2024-10-30T00:00:00Z'))).toBe(1);
		expect(epochAt(at('2026-12-01T23:59:59Z'))).toBe(109);
		expect(epochAt(at('2026-12-02T00:00:00Z'))).toBe(110);
		expect(epochRange(110).start.toISOString()).toBe('2026-12-02T00:00:00.000Z');
		expect(epochRange(110).label).toBe('Dec 2 – Dec 8, 2026');
	});
});

describe('rewardWeeks', () => {
	// Thursday; 90 days back from today is Saturday 2026-09-12.
	const now = at('2026-12-10T12:00:00Z');

	it('groups daily rows into weeks, newest first, and flags the current week in progress', () => {
		const weeks = rewardWeeks(
			[
				day('2026-12-01', 1, 1_000_000),
				day('2026-12-02', 2, 2_000_000),
				day('2026-12-08', 3, 3_000_000),
				day('2026-12-09', 4, 4_000_000),
				day('2026-12-10', 5, 5_000_000)
			],
			{ now, days: 90 }
		);
		expect(weeks[0]).toMatchObject({
			label: 'Dec 9 – Dec 15, 2026',
			inProgress: true,
			count: 9,
			amount: 9_000_000
		});
		// The Tuesday row (Dec 8) belongs to the week that started Dec 2.
		expect(weeks[1]).toMatchObject({
			label: 'Dec 2 – Dec 8, 2026',
			inProgress: false,
			count: 5,
			amount: 5_000_000
		});
		expect(weeks[2]).toMatchObject({ label: 'Nov 25 – Dec 1, 2026', count: 1 });
		// A week with no rows inside the window shows zero.
		expect(weeks[3]).toMatchObject({ label: 'Nov 18 – Nov 24, 2026', count: 0, amount: 0 });
		expect(weeks.filter((week) => week.inProgress)).toHaveLength(1);
	});

	it('drops the oldest week when the window covers only part of it', () => {
		const weeks = rewardWeeks([day('2026-09-13', 7, 7_000_000), day('2026-09-16', 1, 1_000_000)], {
			now,
			days: 90
		});
		expect(weeks).toHaveLength(13);
		expect(weeks.at(-1)).toMatchObject({ label: 'Sep 16 – Sep 22, 2026', count: 1 });
		expect(weeks.some((week) => week.label.startsWith('Sep 9'))).toBe(false);
		expect(weeks.reduce((sum, week) => sum + week.count, 0)).toBe(1);
	});

	it('returns no weeks for no rows', () => {
		expect(rewardWeeks([], { now, days: 90 })).toEqual([]);
	});
});

describe('allocatedVsPaid', () => {
	it('starts the comparison the week after the last weekly distribution', () => {
		expect(GO_LIVE_EPOCH).toBe(111);
		expect(GO_LIVE_EPOCH).toBe(LAST_WEEKLY_REWARD_EPOCH + 1);
		expect(epochRange(GO_LIVE_EPOCH).start.toISOString()).toBe('2026-12-09T00:00:00.000Z');
	});

	it('reads weeks before go-live as paid in full, whatever the test block rewards say', async () => {
		// Thursday; 31 days back from today is Tuesday 2026-11-10.
		const rows = await allocatedVsPaid(
			[
				networkDay('2026-11-10', 99_000_000),
				networkDay('2026-11-11', 1_000_000_000),
				networkDay('2026-12-02', 9_000_000_000_000_000),
				networkDay('2026-12-08', 3_000_000_000),
				networkDay('2026-12-10', 4_000_000_000)
			],
			{ now: at('2026-12-10T12:00:00Z'), days: 31, weeks: 4 }
		);
		expect(rows.map((row) => row.label)).toEqual([
			'Dec 9 – Dec 15, 2026',
			'Dec 2 – Dec 8, 2026',
			'Nov 25 – Dec 1, 2026',
			'Nov 18 – Nov 24, 2026',
			'Nov 11 – Nov 17, 2026'
		]);
		expect(rows[0]).toMatchObject({
			epoch: 111,
			inProgress: true,
			allocated: await getTokensByEpoch(111),
			paid: 4_000,
			percent: null,
			paidInFull: false
		});
		// Epoch 110 has large test block rewards, epoch 109 none.
		for (const [index, epoch] of [110, 109, 108, 107].entries()) {
			const allocated = await getTokensByEpoch(epoch);
			expect(rows[index + 1]).toMatchObject({
				epoch,
				inProgress: false,
				allocated,
				paid: allocated,
				percent: 100,
				paidInFull: true
			});
		}
	});

	it('compares the go-live week with its block rewards once it is complete', async () => {
		const rows = await allocatedVsPaid(
			[
				networkDay('2026-12-08', 50_000_000_000),
				networkDay('2026-12-09', 200_000_000_000),
				networkDay('2026-12-15', 300_000_000_000),
				networkDay('2026-12-16', 7_000_000)
			],
			{ now: at('2026-12-17T12:00:00Z'), days: 31, weeks: 4 }
		);
		const allocated = await getTokensByEpoch(111);
		expect(rows[0]).toMatchObject({ epoch: 112, inProgress: true, paid: 7, percent: null });
		expect(rows[1]).toMatchObject({
			epoch: 111,
			inProgress: false,
			allocated,
			paid: 500_000,
			paidInFull: false
		});
		expect(rows[1].percent).toBeCloseTo((500_000 / allocated) * 100, 10);
		expect(rows[2]).toMatchObject({ epoch: 110, percent: 100, paidInFull: true });
	});

	it('drops a complete week that lies partly outside the 31 days', async () => {
		// Saturday; 31 days back from today is Thursday 2026-11-12, inside the week from Nov 11.
		const rows = await allocatedVsPaid([networkDay('2026-11-12', 1_000_000)], {
			now: at('2026-12-12T12:00:00Z'),
			days: 31,
			weeks: 4
		});
		expect(rows.map((row) => row.label)).toEqual([
			'Dec 9 – Dec 15, 2026',
			'Dec 2 – Dec 8, 2026',
			'Nov 25 – Dec 1, 2026',
			'Nov 18 – Nov 24, 2026'
		]);
	});

	it('keeps at most the asked number of complete weeks', async () => {
		const rows = await allocatedVsPaid([], {
			now: at('2026-12-10T12:00:00Z'),
			days: 31,
			weeks: 2
		});
		expect(rows).toHaveLength(3);
	});
});

describe('weekText', () => {
	const week = (epoch: number, inProgress: boolean) => ({ epoch, label: 'Week', inProgress });

	it('marks the go-live week, the week in progress and weeks with missing days', () => {
		expect(weekText(week(110, false))).toBe('Week');
		expect(weekText(week(111, true))).toBe('Week (go-live week, in progress)');
		expect(weekText(week(111, false))).toBe('Week (go-live week)');
		expect(weekText(week(112, true))).toBe('Week (in progress)');
		expect(weekText(week(112, false), true)).toBe('Week (some days missing)');
		expect(weekText(week(112, true), true)).toBe('Week (in progress)');
	});
});

describe('block reward weeks', () => {
	const weeks = blockRewardWeeks(new Date('2026-12-10T12:00:00Z'));

	it('lists the current week and every earlier one back to epoch 104', () => {
		expect(weeks.map((week) => week.epoch)).toEqual([111, 110, 109, 108, 107, 106, 105, 104]);
		expect(weeks[0]).toEqual({
			epoch: 111,
			label: 'Dec 9 – Dec 15, 2026',
			inProgress: true,
			weeklyRewards: false
		});
		expect(weeks.filter((week) => week.inProgress)).toHaveLength(1);
		expect(weeks.slice(1).every((week) => week.weeklyRewards)).toBe(true);
	});

	it('moves to the next week at Wednesday 00:00 UTC', () => {
		expect(blockRewardWeeks(new Date('2026-12-15T23:59:59.999Z'))[0].epoch).toBe(111);
		expect(blockRewardWeeks(new Date('2026-12-16T00:00:00Z'))[0].epoch).toBe(112);
	});

	it('chooses the requested week', () => {
		expect(chosenWeek(weeks, '104').epoch).toBe(104);
		expect(chosenWeek(weeks, '110').epoch).toBe(110);
		expect(chosenWeek(weeks, '111').epoch).toBe(111);
	});

	it.each([null, '', '103', '112', '0', '-110', '110.5', '0110', ' 110', '1e2', '0x6e', 'latest'])(
		'falls back to the current week for %j',
		(param) => {
			expect(chosenWeek(weeks, param).epoch).toBe(111);
		}
	);
});
