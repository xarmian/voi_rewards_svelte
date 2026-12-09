import { expect, test, vi } from 'vitest';
import { render } from 'svelte/server';
// The rollback (flag on) path: with the switch pinned on, the real-time copy keeps its testing
// and weekly wording. switch.copy.test.ts covers the same copy with the switch off.
vi.mock('$lib/epochRewards/config', () => ({ EPOCH_REWARDS_ENABLED: true }));
import {
	BLOCK_REWARDS_PAUSED_TEXT,
	BLOCK_REWARD_STATUS_TEXT
} from '$lib/rewards/blockRewardStatus';
import { REALTIME_BLOCK_REWARDS_TESTING } from '$lib/rewards/blockRewardLabels';
import { rateText } from '$lib/component/calculatorBlockRewards';
import { FORECAST_ASSUMPTIONS } from '$lib/rewards/blockRewardForecast';
import { blockRewardDayRows, blockRewardSummary } from '$lib/network/blockRewards';
import Export from '$lib/component/TransactionExportPanel.svelte';

test('real-time constants keep the testing and weekly copy', () => {
	expect(REALTIME_BLOCK_REWARDS_TESTING).toBe(true);
	expect(BLOCK_REWARDS_PAUSED_TEXT).toBe(
		'Real-time block rewards are paused while they are in testing. Epoch rewards continue until testing is complete.'
	);
	expect(BLOCK_REWARD_STATUS_TEXT.contract).toBe(
		"This contract's program can't register for real-time block rewards yet. Epoch rewards continue until it is upgraded."
	);
	expect(
		rateText({ chance: 1, expectedCount: 1, range: [0, 2], expectedMicroVoi: 15000 }, 1e6)
	).toBe('≈ 1.50% a year while funded');
	expect(FORECAST_ASSUMPTIONS).toContain('stay funded');
});
test('the network block reward summary keeps its epoch clause', () => {
	const rows = blockRewardDayRows([
		{
			day: '2026-11-14',
			blocks: 30_000,
			rewardedBlocks: 1_234,
			amount: 1_500_000,
			feesCollected: 0,
			lastRound: null
		}
	]);
	expect(blockRewardSummary(rows)).toMatch(/epoch rewards are not included/i);
});
test('the export names the epoch reward choice without the past weekly label', () => {
	const body = render(Export, {
		props: {
			pageAddress: 'A',
			suggestions: [],
			suggestionsAvailable: true,
			stakingContracts: [],
			stakingContractsAvailable: true,
			onclose: () => {}
		}
	}).body;
	const text = body.replace(/<[^>]+>/g, ' ');
	expect(text).toContain('Epoch rewards');
	expect(text).not.toContain('Past weekly');
});
