import { render } from 'svelte/server';
import WalletOverview from '$lib/ds/WalletOverview/WalletOverview.svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
	account: vi.fn(),
	accountOrPrevious: vi.fn(),
	tokens: vi.fn(),
	locks: vi.fn(),
	app: vi.fn(),
	consensus: vi.fn(),
	onlineStake: vi.fn(),
	incentive: vi.fn(),
	supply: vi.fn()
}));
vi.mock('$lib/rewards/blockRewardChain', () => ({ readOnlineStake: mocks.onlineStake }));
vi.mock('$lib/chain/keyreg', async (original) => ({
	...(await original<typeof import('$lib/chain/keyreg')>()),
	contractIncentiveOf: async (read: () => Promise<unknown>) => {
		await read();
		return mocks.incentive();
	}
}));
vi.mock('$lib/utils/algod', () => ({
	algodClient: { getApplicationByID: () => ({ do: mocks.app }) }
}));
vi.mock('$lib/stores/accounts', () => ({
	getAccountInfo: mocks.accountOrPrevious,
	requireAccountInfo: mocks.account,
	getConsensusInfo: mocks.consensus,
	getSupplyInfo: () => mocks.supply()
}));
vi.mock('$lib/services/lockvest', () => ({ getLockContractsByOwner: mocks.locks }));
vi.mock('$lib/services/accounts', () => ({ fetchFungibleTokens: mocks.tokens }));
vi.mock('$lib/stores/price', async () => {
	const { writable } = await import('svelte/store');
	return { fetchVoiPrice: async () => {}, voiPrice: writable({ price: 0.001, error: null }) };
});
import { loadWallet, readContract } from './load';
import { summarizeWallet } from './summary';
import type { FungibleTokenType } from '$lib/types/assets';

beforeEach(() => {
	mocks.consensus.mockReset();
	mocks.supply.mockReset().mockResolvedValue({ 'current-round': 100, 'online-money': 1e12 });
	mocks.onlineStake.mockReset().mockResolvedValue(1e15);
	mocks.incentive.mockReset().mockResolvedValue('incapable');
	mocks.app
		.mockReset()
		.mockResolvedValue({ params: { globalState: [], approvalProgram: new Uint8Array([1]) } });
	mocks.locks.mockResolvedValue([]);
	mocks.account.mockResolvedValue({
		amount: 1e9,
		status: 'Online',
		round: 100,
		minBalance: 100000
	});
	mocks.accountOrPrevious.mockReset().mockImplementation((address) => mocks.account(address));
	mocks.tokens.mockResolvedValue({ tokens: [], partial: false });
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response('{}'))
	);
});
afterEach(() => vi.unstubAllGlobals());

it('loads the algod minimum balance in VOI', async () => {
	const data = await loadWallet('OWNER', 'OWNER');
	expect(data.owner.minBalance).toBe(0.1);
});

it.each([undefined, null, NaN, Infinity])(
	'leaves a missing or non-finite minimum balance (%s) unknown',
	async (minBalance) => {
		mocks.account.mockResolvedValue({ amount: 1e9, status: 'Online', minBalance });
		const data = await loadWallet('OWNER', 'OWNER');
		expect(data.owner.minBalance).toBeNull();
	}
);

it('makes no proposals API request and takes the share from algod online stake', async () => {
	const daily = (stake: number) => (86400 / 2.8) * (1000 / stake);
	const data = await loadWallet('OWNER', 'OWNER');
	for (const [url] of vi.mocked(fetch).mock.calls)
		expect(String(url)).not.toContain('//api.voirewards.com/');
	expect(data).not.toHaveProperty('current');
	expect(data.primary.expectedBlocksPerDay).toBeCloseTo(daily(1e6), 10);
});
it('a failed account read rejects rather than inventing a zero balance', async () => {
	mocks.account.mockRejectedValue(new Error('algod unavailable'));
	await expect(loadWallet('OWNER', 'OWNER')).rejects.toThrow('algod unavailable');
});
it('a forced refresh rejects when the account read fails, although a previous account is cached', async () => {
	mocks.accountOrPrevious.mockResolvedValue({ amount: 1e9, status: 'Online', round: 100 });
	mocks.account.mockRejectedValue(new Error('algod unavailable'));
	await expect(loadWallet('OWNER', 'OWNER', true)).rejects.toThrow('algod unavailable');
	expect(mocks.account).toHaveBeenCalledWith('OWNER', { force: true });
});
it('a partial token response marks valuation unavailable', async () => {
	mocks.tokens.mockResolvedValue({ tokens: [], partial: true });
	expect((await loadWallet('OWNER', 'OWNER')).tokens.state).toBe('error');
});

const token = (fields: Partial<FungibleTokenType>): FungibleTokenType => ({
	id: '1',
	name: 'Asset',
	symbol: 'AST',
	type: 'arc200',
	balance: 1_000_000,
	decimals: 6,
	value: 7,
	usdValue: 0.007,
	imageUrl: '',
	verified: false,
	...fields
});

it('shows a known subtotal, not a total, when a token has no price', async () => {
	mocks.account.mockResolvedValue({ amount: 100e6, status: 'Offline', minBalance: 100000 });
	mocks.tokens.mockResolvedValue({
		tokens: [token({}), token({ id: '2', value: 0, usdValue: null })],
		partial: false
	});
	const data = await loadWallet('OWNER', 'OWNER');
	const summary = summarizeWallet({ ...data, state: 'ready', now: Date.now() });
	expect(summary.holdings.total).toBeNull();
	expect(summary.holdings.subtotal).toBe(107);
	const overview = render(WalletOverview, {
		props: {
			summary,
			contracts: data.contracts,
			pageAddress: 'OWNER',
			accountState: { state: 'read-only' },
			now: Date.now(),
			onrefresh: () => {}
		}
	}).body;
	expect(overview).toContain('Known subtotal; 1 token has no price');
});

it('counts a repeated token row once and a zero balance as priced', async () => {
	mocks.account.mockResolvedValue({ amount: 100e6, status: 'Offline', minBalance: 100000 });
	mocks.tokens.mockResolvedValue({
		tokens: [token({}), token({}), token({ id: '2', balance: 0, value: 0, usdValue: 0 })],
		partial: false
	});
	const data = await loadWallet('OWNER', 'OWNER');
	const summary = summarizeWallet({ ...data, state: 'ready', now: Date.now() });
	expect(summary.holdings.total).toBe(107);
	expect(summary.holdings.tokenCount).toBe(2);
});

it.each(['Offline', 'Online'])(
	'withholds whole-wallet staking figures for an %s owner when Lockvest lookup rejects',
	async (status) => {
		mocks.locks.mockRejectedValue(new Error('Lockvest unavailable'));
		mocks.account.mockResolvedValue({ amount: 1234e6, status });
		const data = await loadWallet('OWNER', 'OWNER');
		const summary = summarizeWallet({ ...data, state: 'ready', now: Date.now() });
		expect(data.owner.balance).toBe(1234);
		expect(summary.state).toBe('ready');
		expect(summary.contractsReady).toBe(false);
		expect(summary.holdings.total).toBeNull();
		const overview = render(WalletOverview, {
			props: {
				summary,
				contracts: data.contracts,
				pageAddress: 'OWNER',
				accountState: { state: 'yours', signingEntry: { address: 'OWNER', app: 'kibisis' } },
				now: Date.now(),
				onrefresh: () => {}
			}
		}).body;
		const text = overview.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
		for (const claim of [
			'Offline',
			'0 VOI',
			'0 blocks',
			'All online accounts OK',
			'4,096 blocks'
		]) {
			expect(text).not.toContain(claim);
		}
		// The online stake is withheld: without the contracts it would be an undercount.
		expect(text).toContain('Staked online: Unavailable');
		expect(text).not.toMatch(/Staked online: (?!Unavailable)/);
		expect(text).toContain('Node health unavailable');
		// Each unavailable staking card has an actual retry button.
		for (const title of ['Node health']) {
			const card = overview
				.replace(/<!--[\s\S]*?-->/g, '')
				.split('<h2')
				.find((part) => part.includes(`>${title}</h2>`));
			expect(card?.split('</section>')[0]).toContain('>Retry</button>');
		}
		expect(overview).not.toContain('aria-roledescription="chart"');
		expect(summary.contractSet).toBe('unavailable');
		expect(overview).toContain('Withdrawable balance unavailable');
		expect(overview).toContain('Retry');
		expect(overview).not.toContain('No lock contracts');
		expect(overview).not.toContain('aria-haspopup="menu"');
	}
);

it.each(['app 404', 'app timeout'])(
	'keeps known contracts and staking figures when one contract has %s',
	async (reason) => {
		mocks.locks.mockResolvedValue([{ contractAddress: 'ESCROW', contractId: 7 }]);
		mocks.app.mockRejectedValue(new Error(reason));
		mocks.account.mockImplementation(async (address: string) => ({
			amount: address === 'OWNER' ? 1234e6 : 10000e6,
			status: address === 'OWNER' ? 'Offline' : 'Online',
			round: 100,
			lastHeartbeat: 90,
			participation: address === 'OWNER' ? undefined : { voteLastValid: 10000000 }
		}));
		const data = await loadWallet('OWNER', 'OWNER');
		const summary = summarizeWallet({
			...data,
			state: 'ready',
			now: Date.parse('2026-10-25T00:00:00Z')
		});
		const overview = render(WalletOverview, {
			props: {
				summary,
				contracts: data.contracts,
				pageAddress: 'OWNER',
				accountState: { state: 'read-only' },
				now: Date.now(),
				onrefresh: () => {}
			}
		}).body;
		expect(overview).toContain('href="/wallet/ESCROW"');
		expect(overview).toContain('1 of 1 contracts online');
		expect(overview).toContain('All online accounts OK');
		expect(overview).toContain('Unavailable');
		expect(overview).toContain('Withdrawable balance unavailable');
		expect(overview).toContain('Unlock schedules unavailable');
		expect(overview).toContain('Locked balance unavailable');
		expect(overview).not.toContain('aria-roledescription="chart"');
		expect(overview).not.toContain('>Retry</button>');
		expect(summary.contractSet).toBe('ready');
		expect(summary.contractsReady).toBe(false);
		expect(summary.stakedOnline).toBe(10000);
		expect(summary.holdings.total).toBeNull();
		expect(summary.withdrawable).toBeNull();
	}
);

describe('node health reads', () => {
	const eligibleOwner = {
		amount: 1e12,
		status: 'Online',
		incentiveEligible: true,
		round: 100_000,
		lastProposed: 99_000,
		lastHeartbeat: 95_000,
		minBalance: 100000,
		participation: { voteLastValid: 10_000_000 }
	};

	const onlineMoney = (amount: number) =>
		mocks.supply.mockResolvedValue({ 'current-round': 100, 'online-money': amount });

	it('gives the owner eligibility and heartbeat health from its account record', async () => {
		mocks.account.mockResolvedValue(eligibleOwner);
		onlineMoney(1e15);
		const data = await loadWallet('OWNER', 'OWNER');
		expect(data.owner.health?.eligibility?.status).toEqual({ registered: true, reasons: [] });
		expect(data.owner.health?.heartbeat).toMatchObject({
			silentRounds: 1000,
			overdueAfter: 10_000,
			overdue: false
		});
	});

	it('takes online stake from the supply read it already makes, with no second request', async () => {
		mocks.account.mockResolvedValue(eligibleOwner);
		onlineMoney(1e15);
		await loadWallet('OWNER', 'OWNER');
		expect(mocks.onlineStake).not.toHaveBeenCalled();
		expect(mocks.supply).toHaveBeenCalledTimes(1);
	});

	it('gives an account without the incentive fee no overdue verdict, since it cannot be suspended', async () => {
		const silent = { ...eligibleOwner, lastProposed: 1, lastHeartbeat: 1 };
		onlineMoney(1e15);
		mocks.account.mockResolvedValue({ ...silent, incentiveEligible: false });
		expect((await loadWallet('OWNER', 'OWNER')).owner.health?.heartbeat?.overdue).toBe(false);
		mocks.account.mockResolvedValue(silent);
		expect((await loadWallet('OWNER', 'OWNER', true)).owner.health?.heartbeat?.overdue).toBe(true);
	});

	it('carries contract eligibility from the program it already read', async () => {
		mocks.locks.mockResolvedValue([{ contractAddress: 'ESCROW', contractId: 7 }]);
		mocks.incentive.mockResolvedValue('capable');
		mocks.account.mockResolvedValue({ ...eligibleOwner, incentiveEligible: false });
		const data = await loadWallet('OWNER', 'OWNER');
		const [contract] = data.contracts;
		expect(mocks.app).toHaveBeenCalledTimes(1);
		expect(contract.details?.accountInfo).toMatchObject({ incentiveEligible: false, amount: 1e12 });
		expect(contract.details?.eligibility?.status.reasons.map((r) => r.code)).toEqual([
			'not-opted-in'
		]);
		expect(contract.health?.eligibility).toBe(contract.details?.eligibility);
		expect(contract.health?.heartbeat?.silentRounds).toBe(1000);
	});

	it('reads an unverified contract program as not registered with the contract reason', async () => {
		mocks.incentive.mockResolvedValue('unverified');
		mocks.account.mockResolvedValue(eligibleOwner);
		const details = await readContract(
			{
				address: 'ESCROW',
				contractId: 7,
				balance: 0,
				isParticipating: false,
				round: 0,
				voteLastValid: null
			},
			false
		);
		expect(details.eligibility?.status.reasons[0].code).toBe('contract');
		expect(details.eligibility?.canMakeEligible).toBe(false);
		expect(details).not.toHaveProperty('consensusDetails');
	});

	it.each([false, true])('never requests walletDetails (force %s)', async (force) => {
		mocks.locks.mockResolvedValue([{ contractAddress: 'ESCROW', contractId: 7 }]);
		mocks.account.mockResolvedValue(eligibleOwner);
		await loadWallet('OWNER', 'OWNER', force);
		expect(mocks.consensus).not.toHaveBeenCalled();
		for (const [url] of vi.mocked(fetch).mock.calls)
			expect(String(url)).not.toContain('walletDetails');
	});
});

describe('contract reads', () => {
	it('reads a contract account once on a forced refresh, so its row and details agree', async () => {
		let amount = 5e9;
		mocks.locks.mockResolvedValue([{ contractAddress: 'ESCROW', contractId: 7 }]);
		mocks.account.mockReset().mockImplementation(async (address: string) => ({
			amount: address === 'ESCROW' ? (amount += 1e9) : 1e9,
			status: 'Online',
			round: 100,
			minBalance: 100000
		}));
		const [contract] = (await loadWallet('OWNER', 'OWNER', true)).contracts;
		expect(contract.details!.balance / 1e6).toBe(contract.balance);
		expect(mocks.account.mock.calls.filter(([address]) => address === 'ESCROW')).toHaveLength(1);
	});

	it('reads only the contract shown on a contract page', async () => {
		mocks.locks.mockResolvedValue(
			[1, 2, 3].map((n) => ({ contractAddress: `CONTRACT${n}`, contractId: n }))
		);
		mocks.account.mockClear();
		const data = await loadWallet('OWNER', 'CONTRACT2');
		expect(new Set(mocks.account.mock.calls.map(([address]) => address))).toEqual(
			new Set(['OWNER', 'CONTRACT2'])
		);
		expect(mocks.app).toHaveBeenCalledTimes(1);
		expect(data.contracts.map((contract) => contract.address)).toEqual(['CONTRACT2']);
	});

	it('values tokens while a contract application read is still pending', async () => {
		mocks.locks.mockResolvedValue([{ contractAddress: 'ESCROW', contractId: 7 }]);
		mocks.tokens.mockClear();
		let release!: (app: unknown) => void;
		mocks.app.mockReturnValue(new Promise((resolve) => (release = resolve)));
		const load = loadWallet('OWNER', 'OWNER');
		try {
			await vi.waitFor(() => expect(mocks.app).toHaveBeenCalledTimes(1));
			await vi.waitFor(() => expect(mocks.tokens).toHaveBeenCalledTimes(1));
		} finally {
			release({ params: { globalState: [], approvalProgram: new Uint8Array([1]) } });
		}
		const data = await load;
		expect(data.tokens.state).toBe('ready');
		expect(data.contracts[0].details).not.toBeNull();
	});
});
