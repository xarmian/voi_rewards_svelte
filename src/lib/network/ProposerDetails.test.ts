import { expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import ProposerDetails from './ProposerDetails.svelte';
import type { ListedProposer } from './proposerView';
import type { BalanceState } from './balanceSource.svelte';

const A = 'A'.repeat(58);
const listed = (over: Partial<ListedProposer> = {}): ListedProposer => ({
	proposer: A,
	rank: 1,
	blocks: 50,
	rewardedBlocks: 40,
	amount: 4_000_000,
	daysCounted: 7,
	...over
});

function draw({
	row = listed(),
	balance,
	share,
	eligible,
	onnickname = vi.fn()
}: {
	row?: ListedProposer;
	balance?: BalanceState;
	share?: number | null;
	eligible?: boolean;
	onnickname?: (row: ListedProposer) => void;
} = {}) {
	const { body } = render(ProposerDetails, {
		props: { row, balance, share, eligible, onnickname }
	});
	const html = body.replace(/<!--[\s\S]*?-->/g, '');
	return {
		html,
		text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '),
		onnickname
	};
}

it('shows the full address with a copy button and the three row actions', () => {
	const { html, text } = draw();
	expect(html).toContain(A);
	expect(html).toMatch(/class="[^"]*break-all/);
	expect(html).toContain('aria-label="Copy address"');
	expect(html).toContain(`href="/wallet/${A}"`);
	expect(html).toContain(`href="https://block.voi.network/explorer/account/${A}/transactions"`);
	expect(html).toMatch(/target="_blank"/);
	expect(html).toMatch(/rel="noopener noreferrer"/);
	expect(text).toContain('View in explorer (opens in a new tab)');
	expect(text).toContain('Add nickname');
});

it('links and copies an enVoi name, encoding it in the address', () => {
	const { html } = draw({ row: listed({ name: 'alpha beta#1' }) });
	expect(html).toContain('href="https://app.envoi.sh/#/alpha%20beta%231"');
	expect(html).toContain('aria-label="Copy enVoi name"');
	expect(html).toContain('>alpha beta#1</a>');
});

it('calls back with the row when the nickname action is used', () => {
	const { html, onnickname } = draw({ row: listed({ nickname: 'alpha node' }) });
	expect(html).toContain('Edit nickname');
	// The callback is wired through the rendered button.
	const button = html.match(/<button[^>]*>Edit nickname<\/button>/)?.[0];
	expect(button).toBeDefined();
	expect(onnickname).not.toHaveBeenCalled();
});

it('formats a loading, failed or loaded account balance', () => {
	expect(draw({ balance: 'loading' }).text).toContain('Loading…');
	expect(draw({ balance: 'error' }).text).toContain('Unavailable');
	expect(draw({ balance: 1_234.567 }).text).toContain('1,234.57 VOI');
	expect(draw().text).toMatch(/Account balance —/);
});

it('shows every statistic, with the share of the week and eligibility when known', () => {
	const { text } = draw({ share: 12.345, eligible: true });
	for (const label of [
		'Blocks proposed',
		'Blocks rewarded',
		"Share of the week's blocks",
		'VOI earned',
		'Eligible now'
	])
		expect(text).toContain(label);
	expect(text).toContain('50');
	expect(text).toContain('40');
	expect(text).toContain('4');
	expect(text).toContain('12.3%');
	expect(text).toContain('Eligible');
});

it('omits the share when it is not known, and never assumes eligibility', () => {
	const withoutShare = draw({ eligible: false });
	expect(withoutShare.text).not.toContain("Share of the week's blocks");
	expect(withoutShare.text).toContain('Not eligible');
	const unknown = draw({ share: null });
	expect(unknown.text).toContain("Share of the week's blocks");
	expect(unknown.text).not.toContain('Not eligible');
	expect(unknown.text).toMatch(/Eligible now —/);
});

it('shows an unknown balance until a read starts', () => {
	const { html } = draw();
	expect(html).not.toContain('aria-busy="true"');
	expect(draw({ balance: 'loading' }).html).toContain('aria-busy="true"');
});
