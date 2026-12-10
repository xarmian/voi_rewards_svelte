import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { render } from 'svelte/server';
vi.mock('$app/state', () => ({ page: { url: new URL('https://example.test/') } }));
import {
	BLOCK_REWARDS_PAUSED_TEXT,
	BLOCK_REWARD_STATUS_TEXT
} from '$lib/rewards/blockRewardStatus';
import { warningText } from '$lib/rewards/transition';
import { rateText } from '$lib/component/calculatorBlockRewards';
import { FORECAST_ASSUMPTIONS } from '$lib/rewards/blockRewardForecast';
import Home from '../../routes/(site)/HomeBlockRewards.svelte';
import Calculator from '$lib/component/CalculatorBlockRewards.svelte';
import Export from '$lib/component/TransactionExportPanel.svelte';
import NodePage from '../../routes/(site)/how_to_node/+page.svelte';
import { faqData } from '$lib/faqData';
import { resolveHash } from '../../routes/(site)/faq/faqView';

test('real-time constants describe the active program', () => {
	expect(BLOCK_REWARDS_PAUSED_TEXT).toBe(
		'Real-time block rewards are paused until the fee sink is refilled.'
	);
	expect(BLOCK_REWARD_STATUS_TEXT.contract).toBe(
		"This contract's program can't register for real-time block rewards, so it earns no rewards until it is upgraded."
	);
	expect(
		rateText({ chance: 1, expectedCount: 1, range: [0, 2], expectedMicroVoi: 15000 }, 1e6)
	).toBe('≈ 1.50% a year');
	expect(FORECAST_ASSUMPTIONS).not.toContain('stay funded');
});
test('warnings use ended-program wording and the banner shows only account warnings', () => {
	expect(warningText('This account')).toBe("This account isn't earning real-time rewards.");
	const banner = readFileSync(
		new URL('../ds/TransitionBanner/TransitionBanner.svelte', import.meta.url),
		'utf8'
	);
	expect(banner).toContain('{#if mounted && warning}');
	expect(banner).not.toMatch(/localStorage|bannerText|countdown|BANNER_BUTTON/);
});
test('real-time surfaces remove testing and ongoing weekly copy', () => {
	const bodies = [
		render(Home).body,
		render(Calculator, { props: { stake: 30000, price: null } }).body,
		render(Export, {
			props: {
				pageAddress: 'A',
				suggestions: [],
				suggestionsAvailable: true,
				stakingContracts: [],
				stakingContractsAvailable: true,
				onclose: () => {}
			}
		}).body,
		render(NodePage, { props: { data: { faqHighlights: [] } } }).body
	];
	// Export retains the explicitly historical filter label.
	for (const body of bodies)
		expect(body.replace(/<[^>]+>/g, ' ').replace('Past weekly epoch rewards', '')).not.toMatch(
			/Testing|\(testing\)|epoch|each week/i
		);
	expect(bodies[2]).toContain('Past weekly epoch rewards');
});
test('the legacy epoch-rewards FAQ hash resolves to the rewritten question', () => {
	expect(
		resolveHash(faqData, '#can-locked-or-non-vested-voi-tokens-earn-epoch-rewards-')?.question
	).toBe('Can **Locked** or Non-vested Voi tokens earn rewards?');
});
