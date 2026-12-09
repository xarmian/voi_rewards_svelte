import { beforeEach, expect, test, vi } from 'vitest';
import { render } from 'svelte/server';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { epochRange } from './calendar';

// The rollback (flag on) path: with the switch pinned on, reads start in today's order.
vi.mock('$lib/epochRewards/config', () => ({ EPOCH_REWARDS_ENABLED: true }));
const order = vi.hoisted(() => [] as string[]);
const mocks = vi.hoisted(() => ({ rows: vi.fn(), account: vi.fn() }));
vi.mock('$lib/utils/algod', () => ({
	algodClient: { getApplicationByID: () => ({ do: async () => ({ params: { globalState: [] } }) }) }
}));
vi.mock('$lib/stores/accounts', () => ({
	getAccountInfo: mocks.account,
	requireAccountInfo: mocks.account,
	getSupplyInfo: async () => {
		order.push('supply');
		return { 'current-round': 100, 'online-money': 1e12 };
	}
}));
vi.mock('./blacklist', () => ({
	getBlacklistBalance: async () => {
		order.push('blacklist');
		return 0;
	}
}));
vi.mock('$lib/services/lockvest', () => ({
	getLockContractsByOwner: async () => {
		order.push('locks');
		return [];
	}
}));
vi.mock('$lib/services/accounts', () => ({
	fetchFungibleTokens: async () => ({ tokens: [], partial: false })
}));
vi.mock('$lib/stores/price', async () => {
	const { writable } = await import('svelte/store');
	return {
		fetchVoiPrice: async () => {
			order.push('price');
		},
		voiPrice: writable({ price: 0.001, error: null })
	};
});
vi.mock('$lib/utils', () => ({ getTokensByEpoch: async () => 2000000 }));
vi.mock('./dataTable', () => ({
	dataTable: {
		fetchDateRanges: async () => {
			order.push('dates');
			return Array.from({ length: 13 }, (_, i) => ({ epoch: 92 + i, id: epochRange(92 + i).id }));
		},
		fetchData: mocks.rows
	}
}));
vi.mock('$lib/component/RegisterVoteKey.svelte', () => ({ default: () => {} }));
vi.mock('$lib/component/WithdrawModal.svelte', () => ({ default: () => {} }));
import { loadWallet } from '$lib/wallet/load';
import { summarizeWallet, type WalletContract } from '$lib/wallet/summary';
import WalletOverview from '$lib/ds/WalletOverview/WalletOverview.svelte';
import WalletContracts from '$lib/ds/WalletContracts/WalletContracts.svelte';
import WalletRewards from '$lib/ds/WalletRewards/WalletRewards.svelte';

beforeEach(() => {
	order.length = 0;
	mocks.account.mockResolvedValue({ amount: 1e9, status: 'Online', round: 100 });
	mocks.rows.mockImplementation(async () => ({
		data: [{ proposer: 'OWNER', block_count: 10 }],
		num_blocks: 100000,
		num_blocks_ballast: 0,
		max_timestamp: '2026-10-25T00:00:00Z'
	}));
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => {
			order.push(String(url));
			return Response.json({
				epochs: Array.from({ length: 13 }, (_, i) => ({
					epoch_number: 92 + i,
					eligible_online_stake: 1e6
				}))
			});
		})
	);
});

test('the wallet load starts the epoch stake read first, then price, supply, blacklist, locks and dates', async () => {
	const data = await loadWallet('OWNER', 'OWNER');
	expect(order.slice(0, 6)).toEqual([
		'/api/epochs',
		'price',
		'supply',
		'blacklist',
		'locks',
		'dates'
	]);
	expect(data.current?.epoch).toBe(104);
	expect(data.history).toHaveLength(12);
	expect(data.asOf).toBe('2026-10-25T00:00:00Z');
});

/** WalletRewards' reader list, evaluated from its script with stub loaders. */
function walletReaders() {
	const source = readFileSync(
		new URL('../ds/WalletRewards/WalletRewards.svelte', import.meta.url),
		'utf8'
	);
	const script = source.split('<script lang="ts">')[1].split('</script>')[0];
	const ast = ts.createSourceFile('component.ts', script, ts.ScriptTarget.Latest, true);
	const wanted = ast.statements.filter(
		(node) =>
			(ts.isVariableStatement(node) &&
				node.declarationList.declarations.some(
					(d) => ts.isIdentifier(d.name) && ['epochReaders', 'readers'].includes(d.name.text)
				)) ||
			(ts.isFunctionDeclaration(node) && node.name?.text === 'refresh')
	);
	const loads: string[] = [];
	const loader = (name: string) => ({ [name]: async () => {} })[name];
	const names = [
		'loadRewardEpochs',
		'loadPayouts',
		'loadRewardAccount',
		'loadEligibleStakes',
		'loadRewardSupply'
	];
	const context: Record<string, unknown> = Object.fromEntries(
		names.map((name) => [name, loader(name)])
	);
	const createReadSource = (read: { name: string }) => ({
		load: () => loads.push(read.name),
		dispose: () => {}
	});
	Object.assign(context, {
		createReadSource,
		pageAddress: 'Y',
		sources: {},
		epoch: {},
		// The switch-on reader factory, wired to the same stub loaders.
		epochRewardReaders: (state: unknown) =>
			state && {
				epochs: createReadSource(context.loadRewardEpochs as { name: string }),
				payouts: createReadSource(context.loadPayouts as { name: string }),
				eligible: createReadSource(context.loadEligibleStakes as { name: string }),
				supply: createReadSource(context.loadRewardSupply as { name: string })
			}
	});
	const code = wanted.map((node) => ts.transpile(node.getText(ast))).join('\n');
	const { readers, refresh } = runInNewContext(`${code}; ({ readers, refresh })`, context);
	return { readers, refresh, loads };
}

test('the rewards readers start in order and Refresh rewards refreshes all five', () => {
	const { readers, refresh, loads } = walletReaders();
	expect(Object.keys(readers)).toEqual(['epochs', 'payouts', 'account', 'eligible', 'supply']);
	refresh();
	expect(loads).toEqual([
		'loadRewardEpochs',
		'loadPayouts',
		'loadRewardAccount',
		'loadEligibleStakes',
		'loadRewardSupply'
	]);
});

const now = Date.parse('2026-10-25T00:00:00Z');
const contract: WalletContract = {
	address: 'ESCROW',
	contractId: 7,
	balance: 10000,
	minBalance: 0.1,
	isParticipating: true,
	round: 100,
	voteLastValid: 300000,
	details: null
};
const current = {
	epoch: 104,
	networkBlocks: 100000,
	onlineStake: 1e6,
	pool: 2000000,
	progress: 0.5,
	blocks: { ESCROW: 1234 }
};
const titles = (html: string) =>
	[...html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map(
		(match) => match[1]
	);
const span = (html: string, title: string) =>
	html
		.replace(/<!--[\s\S]*?-->/g, '')
		.split('<section')
		.find((part) => part.includes(`>${title}</h2>`))
		?.match(/class="([^"]*)"/)?.[1];

test('the Overview keeps its epoch card and chart under their titles, in order', () => {
	const summary = summarizeWallet({
		owner: null,
		contracts: [contract],
		current,
		history: [{ ...current, epoch: 103, progress: 1 }],
		state: 'ready',
		now,
		tokens: { state: 'ready', lp: 0, other: 0, lpCount: 0, tokenCount: 0 }
	});
	const html = render(WalletOverview, {
		props: {
			summary,
			contracts: [contract],
			current,
			historyState: 'ready',
			pageAddress: 'OWNER',
			accountState: { state: 'read-only' },
			now
		}
	}).body;
	expect(titles(html).slice(0, 4)).toEqual([
		'Node health',
		'This epoch so far',
		'Blocks vs expected',
		'Holdings'
	]);
	expect(span(html, 'Node health')).toContain('lg:col-span-5');
	expect(span(html, 'This epoch so far')).toContain('lg:col-span-7');
	expect(span(html, 'Holdings')).toContain('lg:col-span-4');
	expect(html).toContain('aria-label="Epoch 104 elapsed"');
	expect(html).toContain('aria-roledescription="chart"');
});

test('the Contracts table keeps its blocks-this-epoch column', () => {
	const html = render(WalletContracts, {
		props: {
			contracts: [contract],
			current,
			pageAddress: 'OWNER',
			accountState: { state: 'read-only' },
			state: 'ready'
		}
	}).body;
	expect(html).toContain('Blocks this epoch');
	expect(html).toContain('1,234');
});

test('the Rewards tab keeps the epoch table, then the payouts, with no daily proposals chart', () => {
	const html = render(WalletRewards, {
		props: { pageAddress: 'Y', now: new Date('2026-11-07T12:00:00Z') }
	}).body;
	const order = ['Rewards by epoch', 'Refresh rewards', 'Recorded epoch rewards'];
	const at = order.map((label) => html.indexOf(label));
	expect(at.every((index) => index >= 0)).toBe(true);
	expect(at).toEqual([...at].sort((a, b) => a - b));
	expect(html).not.toContain('Daily proposals');
	expect(html).not.toMatch(/class="[^"]*lg:col-span-8[^"]*"/);
});
