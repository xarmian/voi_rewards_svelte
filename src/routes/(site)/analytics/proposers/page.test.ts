import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import type { ProposerBlockRewardWeek } from '$lib/wallet/blockRewards';
import type { Source } from '$lib/wallet/read';
import { shortAddr } from '$lib/ds/format';

const mocks = vi.hoisted(() => ({
	page: { url: new URL('https://example.test/analytics/proposers') },
	source: { state: 'loading' } as Source<unknown>,
	names: {} as Record<string, string>,
	epochs: [] as number[]
}));
vi.mock('$app/state', () => ({ page: mocks.page }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/network/proposers.svelte', () => ({
	PROPOSER_LIMIT: 50,
	createProposerWeek: (getEpoch: () => number) => {
		mocks.epochs.push(getEpoch());
		return { source: mocks.source, names: mocks.names, retry: () => {} };
	}
}));
import Page from './+page.svelte';

const A = 'A'.repeat(58);
const B = 'B'.repeat(58);
const now = Date.parse('2026-12-10T12:00:00Z');
const row = (
	proposer: string,
	over: Partial<ProposerBlockRewardWeek> = {}
): ProposerBlockRewardWeek => ({
	proposer,
	blocks: 12_345,
	rewardedBlocks: 6_789,
	amount: 33_945_500_000,
	daysCounted: 7,
	...over
});
const ready = (value: ProposerBlockRewardWeek[]) => ({
	state: 'ready' as const,
	value,
	asOf: now
});
function show(query = '', source: Source<unknown> = { state: 'loading' }, names = {}) {
	mocks.page.url = new URL(`https://example.test/analytics/proposers${query}`);
	mocks.source = source;
	mocks.names = names;
	const { body, head } = render(Page);
	const html = body.replace(/<!--[\s\S]*?-->/g, '');
	return { html, head, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
}
const selected = (html: string) =>
	[...html.matchAll(/<option\b([^>]*)>/g)]
		.filter((match) => /\bselected\b/.test(match[1]))
		.map((match) => match[1].match(/value="(\d+)"/)?.[1]);

beforeEach(() => {
	vi.useFakeTimers({ now });
	mocks.epochs = [];
});
afterEach(() => vi.useRealTimers());

it('defaults to the current week with a labelled picker, newest first', () => {
	const { html, head, text } = show();
	expect(html).toMatch(/<h1\b[^>]*>Top block proposers<\/h1>/);
	expect(head).toContain('<title>Top block proposers | voirewards</title>');
	expect(head).toContain('name="description"');
	expect(html).toContain('<label for="proposer-week"');
	expect(html).toContain('<select id="proposer-week"');
	const options = [...html.matchAll(/<option\b[^>]*>([^<]*)<\/option>/g)].map((m) => m[1].trim());
	expect(options).toHaveLength(8);
	expect(options[0]).toBe('Dec 9 – Dec 15, 2026 (in progress)');
	expect(options[1]).toBe('Dec 2 – Dec 8, 2026');
	expect(options.at(-1)).toBe('Oct 21 – Oct 27, 2026');
	expect(selected(html)).toEqual(['111']);
	expect(mocks.epochs).toEqual([111]);
	expect(html).toContain('href="/analytics"');
	expect(text).not.toMatch(/payout/i);
});

it.each([
	['?epoch=104', 104],
	['?epoch=110', 110],
	['?epoch=103', 111],
	['?epoch=112', 111],
	['?epoch=', 111],
	['?epoch=abc', 111],
	['?epoch=110.5', 111],
	['?epoch=%3Cscript%3E', 111]
])('reads the week from %s', (query, epoch) => {
	const { html } = show(query);
	expect(mocks.epochs).toEqual([epoch]);
	expect(selected(html)).toEqual([String(epoch)]);
});

it('keeps the chosen week in the address as a new history entry', () => {
	const source = readFileSync(new URL('./+page.svelte', import.meta.url), 'utf8');
	expect(source).toContain("url.searchParams.set('epoch', epoch);");
	expect(source).toContain('goto(url, { keepFocus: true, noScroll: true })');
});

it('says the current week is still in progress, without calling data missing', () => {
	const { text } = show('', ready([row(A, { daysCounted: 2 })]));
	expect(text).toContain('Epoch 111, Dec 9 – Dec 15, 2026 (UTC). This week is still in progress.');
	expect(text).not.toContain('missing');
	expect(text).not.toContain('Weekly rewards were also paid');
});

it('says when a past week has missing days, and that weekly rewards were also paid', () => {
	const missing = show('?epoch=109', ready([row(A, { daysCounted: 6 })])).text;
	expect(missing).toContain('Data for some days of this week is missing.');
	expect(missing).not.toContain('This week is still in progress');
	const complete = show('?epoch=109', ready([row(A)])).text;
	expect(complete).not.toContain('missing');
	expect(complete).toContain('Weekly rewards were also paid for this week and are not included.');
});

it('ranks the proposers, links each wallet and falls back to the short address', () => {
	const { html } = show('?epoch=110', ready([row(A), row(B, { amount: 1_500_000 })]), {
		[A]: 'alpha.voi'
	});
	const headers = [...html.matchAll(/<th\b[^>]*>([^<]+)<\/th>/g)].map((m) => m[1].trim());
	expect(headers).toEqual(['Rank', 'Proposer', 'Blocks proposed', 'Blocks rewarded', 'VOI earned']);
	expect(html).toMatch(new RegExp(`<a href="/wallet/${A}"[^>]*>alpha\\.voi</a>`));
	expect(html).toMatch(new RegExp(`<a href="/wallet/${B}"[^>]*>${shortAddr(B)}</a>`));
	const cells = [...html.matchAll(/<td\b[^>]*>([^<]*)<\/td>/g)]
		.map((m) => m[1].trim())
		.filter(Boolean);
	expect(cells).toEqual(['1', '12,345', '6,789', '33,945.5', '2', '12,345', '6,789', '1.5']);
});

it('escapes a name', () => {
	const { html } = show('', ready([row(A)]), { [A]: '<img src=x>' });
	expect(html).not.toContain('<img src=x>');
});

it('shows the loading, error and empty states', () => {
	expect(show().html).toContain('aria-busy="true"');
	const error = show('?epoch=110', { state: 'error', error: 'down' });
	expect(error.text).toContain('Unable to load Top block proposers, Dec 2 – Dec 8, 2026.');
	expect(error.text).toContain('Retry');
	const empty = show('?epoch=110', { state: 'empty', value: [], asOf: now });
	expect(empty.text).toContain('No block rewards recorded for this week');
});
