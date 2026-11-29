import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { EPOCH_REWARDS_ENABLED } from './config';
test('the committed public snapshot is contiguous, completed and ready before activation', () => {
	const snapshot = JSON.parse(readFileSync('static/data/epoch-history.json', 'utf8'));
	expect(snapshot.source).toBe('epoch-detail');
	expect(Number.isFinite(Date.parse(snapshot.generated_at))).toBe(true);
	expect(snapshot.final_epoch).toBeGreaterThan(0);
	expect(snapshot.final_epoch).toBeLessThanOrEqual(110);
	if (!EPOCH_REWARDS_ENABLED) expect(snapshot.final_epoch).toBe(110);
	expect(snapshot.epochs).toHaveLength(snapshot.final_epoch);
	snapshot.epochs.forEach((row: Record<string, unknown>, index: number) => {
		expect(Object.keys(row).sort()).toEqual(
			[
				'epoch_number',
				'epoch_start',
				'epoch_end',
				'reward',
				'online_stake',
				'ballast_stake',
				'eligible_online_stake',
				'apr',
				'participating_wallets'
			].sort()
		);
		expect(row.epoch_number).toBe(index + 1);
		for (const key of ['epoch_start', 'epoch_end'])
			expect(Number.isFinite(Date.parse(String(row[key])))).toBe(true);
		expect(Date.parse(String(row.epoch_end))).toBeLessThanOrEqual(
			Date.parse('2026-12-08T23:59:59Z')
		);
		expect(Date.parse(String(row.epoch_end))).toBeLessThan(Date.parse(snapshot.generated_at));
		for (const key of [
			'reward',
			'online_stake',
			'ballast_stake',
			'eligible_online_stake',
			'apr',
			'participating_wallets'
		])
			expect(Number.isFinite(row[key])).toBe(true);
	});
});
