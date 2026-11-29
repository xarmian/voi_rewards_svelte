import { expect, test, vi } from 'vitest';
import { buildFaqItems } from './faqData.mjs';
import { resolveHash, slugify } from '../src/routes/(site)/faq/faqView';
import { faqHighlights } from '../src/routes/(site)/how_to_node/highlights';
import { FAQ_HIGHLIGHTS } from '../src/routes/(site)/how_to_node/guides';
const flag = vi.hoisted(() => ({ on: false }));
vi.mock('$lib/epochRewards/config', () => ({
	get EPOCH_REWARDS_ENABLED() {
		return flag.on;
	}
}));
vi.mock('$app/state', () => ({ page: { url: new URL('https://example.test/faq') } }));
test('exactly the five changed questions have real-time variants', () => {
	const items = buildFaqItems('static/content/faq');
	expect(
		items
			.filter((item) => item.realtime)
			.map((item) => item.anchor)
			.sort()
	).toEqual(
		[
			'Can **Locked** or Non-vested Voi tokens earn epoch rewards?',
			'What is the **Voi Staking Program**?',
			'What does it mean to **Lock** my Voi?',
			'What does **Vesting** mean?',
			'What can I do with my VOI Tokens?'
		]
			.map(slugify)
			.sort()
	);
});
test('both switch states retain every highlight and legacy hash; off uses real-time answers', async () => {
	for (const on of [false, true]) {
		flag.on = on;
		vi.resetModules();
		const { faqData } = await import('../src/lib/faqData');
		expect(faqHighlights(faqData, FAQ_HIGHLIGHTS)).toHaveLength(FAQ_HIGHLIGHTS.length);
		const anchor = slugify('Can **Locked** or Non-vested Voi tokens earn epoch rewards?');
		const item = resolveHash(faqData, '#' + anchor);
		expect(item?.anchor).toBe(anchor);
		if (!on) {
			expect(item?.question).toBe('Can **Locked** or Non-vested Voi tokens earn rewards?');
			expect(faqData.map(({ question, answer }) => question + answer).join(' ')).not.toMatch(
				/epoch|weekly rewards|each week/i
			);
		}
		const { render } = await import('svelte/server');
		const { default: Page } = await import('../src/routes/(site)/faq/+page.svelte');
		const body = render(Page, {
			props: {
				data: {
					faqData,
					recentFAQs: [],
					pageMetaTags: { title: 'FAQ', description: 'FAQ', imageUrl: '' }
				}
			}
		}).body;
		expect(body).toContain(`id="${anchor}"`);
	}
});
