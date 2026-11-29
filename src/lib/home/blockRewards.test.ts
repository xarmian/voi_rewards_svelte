import { describe, expect, it } from 'vitest';
import type { NetworkBlockRewardDay } from '$lib/wallet/blockRewards';
import {
	createHomeBlockRewardsState,
	rewardedShare,
	todayDetail,
	todayRow,
	voiFigure,
	weekSeries
} from './blockRewards';

const row = (day: string, amount: number, blocks = 30_000, rewardedBlocks = 1_234) =>
	({
		day,
		blocks,
		rewardedBlocks,
		amount,
		feesCollected: 0,
		lastRound: null
	}) satisfies NetworkBlockRewardDay;
const days = (count: number) =>
	Array.from({ length: count }, (_, i) =>
		row(`2026-11-${String(i + 1).padStart(2, '0')}`, (i + 1) * 1_000_000)
	);

describe('home block reward derivations', () => {
	const NOW = new Date('2026-11-10T12:00:00Z');

	it("takes today's row by its UTC date", () => {
		expect(todayRow(days(10), NOW)?.day).toBe('2026-11-10');
		expect(todayRow([], NOW)).toBeUndefined();
	});

	it('finds no row for today when the data ends on an earlier day', () => {
		expect(todayRow(days(9), NOW)).toBeUndefined();
		expect(todayRow(days(10), new Date('2026-11-11T00:00:30Z'))).toBeUndefined();
	});

	it('shows the rewarded share with one decimal place', () => {
		expect(rewardedShare(1_234, 30_000)).toBe('4.1%');
		expect(todayDetail(row('2026-11-10', 0))).toBe('1,234 of 30,000 blocks rewarded (4.1%)');
	});

	it('shows no share and no NaN before the first block of the day', () => {
		expect(rewardedShare(0, 0)).toBeNull();
		const detail = todayDetail(row('2026-11-10', 0, 0, 0));
		expect(detail).toBe('No blocks yet today');
		expect(detail).not.toMatch(/NaN|%/);
	});

	it('builds the series from the seven UTC dates before today, in VOI, oldest first', () => {
		expect(weekSeries(days(30).slice(0, 10), NOW)).toEqual([3, 4, 5, 6, 7, 8, 9]);
	});

	it('uses the seven dates before today even when today has no row yet', () => {
		expect(weekSeries(days(9), NOW)).toEqual([3, 4, 5, 6, 7, 8, 9]);
	});

	it('leaves out dates with no row and never includes today', () => {
		const gappy = days(10).filter((row) => row.day !== '2026-11-05');
		expect(weekSeries(gappy, NOW)).toEqual([3, 4, 6, 7, 8, 9]);
		expect(weekSeries(days(3), NOW)).toEqual([3]);
		expect(weekSeries(days(2), NOW)).toEqual([]);
		expect(weekSeries([], NOW)).toEqual([]);
	});

	it('formats VOI figures like the wallet block reward card, without the unit', () => {
		expect(voiFigure(2)).toBe('2');
		expect(voiFigure(0.001)).toBe('<0.01');
		expect(voiFigure(0)).toBe('0');
		expect(voiFigure(12_345.678)).toBe('12.35k');
	});

	it('starts both sources loading', () => {
		expect(createHomeBlockRewardsState()).toEqual({
			network: { state: 'loading' },
			funding: { state: 'loading' }
		});
	});
});

import { realtimeApr } from './blockRewards';
import {
	calculatorBlockRewardInputs,
	rateText,
	createCalculatorBlockRewardsState,
	type CalculatorBlockRewardsState
} from '$lib/component/calculatorBlockRewards';
const asOf = Date.parse('2026-11-10T12:00:00Z');
const ready = <T>(value: T) => ({ state: 'ready' as const, value, asOf });
const aprSources = (): CalculatorBlockRewardsState => ({
	funding: ready({ funding: 'funded', bonus: 5e6 }),
	network: ready(days(10)),
	onlineStake: ready(739560000e6),
	lastRound: ready(5e6)
});
describe('real-time home APR', () => {
	it('matches the calculator annual rate and keeps stale data with its timestamp', () => {
		const sources = aprSources();
		const calculated = calculatorBlockRewardInputs(30000, sources);
		const actual = realtimeApr(sources);
		expect(actual.kind).toBe('ready');
		if (actual.kind !== 'ready' || calculated.kind !== 'ready') throw Error('not ready');
		expect(rateText(calculated.year, calculated.stake)).toContain(`${actual.apr.toFixed(2)}%`);
		sources.network = { ...ready(days(10)), state: 'stale', error: 'offline' };
		expect(realtimeApr(sources)).toMatchObject({ kind: 'ready', apr: actual.apr, asOf });
	});
	it('distinguishes loading, paused and unavailable inputs', () => {
		expect(realtimeApr(createCalculatorBlockRewardsState()).kind).toBe('loading');
		const sources = aprSources();
		sources.funding = ready({ funding: 'paused', bonus: 5e6 });
		expect(realtimeApr(sources).kind).toBe('paused');
		for (const change of [
			{ funding: ready({ funding: 'unknown' as const, bonus: null }) },
			{ funding: { state: 'error' as const, error: 'offline' } },
			{ onlineStake: ready(0) },
			{ network: ready([]) }
		])
			expect(realtimeApr({ ...aprSources(), ...change }).kind).toBe('error');
	});
});
