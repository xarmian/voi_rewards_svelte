import { expect, test } from 'vitest';
import { blockRewardSummary } from '$lib/network/blockRewards';

test('the block reward summary omits epoch rewards', () => {
	expect(
		blockRewardSummary([
			{ date: '2026-11-13', blocks: 10, rewardedBlocks: 2, share: 20, voi: 1.5 },
			{ date: '2026-11-14', blocks: 10, rewardedBlocks: 3, share: 30, voi: 2.25 }
		])
	).toBe(
		'Real-time block rewards paid to block proposers, in VOI per UTC day over the last 2 UTC days, totalling 3.75 VOI. Today (UTC) is still in progress.'
	);
});
