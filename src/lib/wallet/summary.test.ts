import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// Epoch rewards are off by default here; the epoch roll-up block covers the rollback (flag on) path.
const flag = vi.hoisted(() => ({ on: false }));
vi.mock('$lib/epochRewards/config', () => ({
	get EPOCH_REWARDS_ENABLED() {
		return flag.on;
	}
}));
afterEach(() => {
	flag.on = false;
});
import { isEmptyContract, summarizeWallet, type WalletAccount, type WalletEpoch } from './summary';
import type { AccountHealth, Eligibility, Heartbeat } from './nodeHealth';
import { BLOCK_REWARD_STATUS_TEXT } from '$lib/rewards/blockRewardStatus';

const owner: WalletAccount = {
	address: 'OWNER',
	balance: 113,
	isParticipating: false,
	contractId: 0,
	voteLastValid: null,
	round: 100
};
const heartbeat = (overrides: Partial<Heartbeat> = {}): Heartbeat => ({
	lastProposedSeconds: 280,
	lastHeartbeatSeconds: 2800,
	silentRounds: 100,
	overdueAfter: 10_000,
	overdue: false,
	...overrides
});
const registered: Eligibility = {
	status: { registered: true, reasons: [] },
	canMakeEligible: false
};
const suspended: Eligibility = {
	status: {
		registered: false,
		reasons: [{ code: 'suspended', text: BLOCK_REWARD_STATUS_TEXT.suspended }]
	},
	canMakeEligible: false
};
const health = (overrides: Partial<AccountHealth> = {}): AccountHealth => ({
	eligibility: registered,
	heartbeat: heartbeat(),
	...overrides
});
const epoch: WalletEpoch = {
	epoch: 104,
	networkBlocks: 100000,
	onlineStake: 1000000,
	pool: 2000000,
	progress: 0.5,
	blocks: { C0: 1060, C1: 1060, C2: 1060 }
};
const online = (address: string): WalletAccount => ({
	...owner,
	address,
	contractId: 1,
	balance: 10000,
	isParticipating: true,
	voteLastValid: 100 + (86400 * 304) / 2.8,
	health: health()
});
const summarize = (contracts: WalletAccount[], current = epoch, primary = owner) =>
	summarizeWallet({
		owner: primary,
		contracts,
		current,
		history: [],
		state: 'ready',
		now: Date.parse('2026-10-25T00:00:00Z')
	});

describe('isEmptyContract', () => {
	it.each([
		{ balance: 0.1, minBalance: 0.1, isParticipating: false, empty: true },
		{ balance: 0.101, minBalance: 0.1, isParticipating: false, empty: true },
		{ balance: 0.102, minBalance: 0.1, isParticipating: false, empty: true },
		{ balance: 0.5, minBalance: 0.1, isParticipating: false, empty: true },
		{ balance: 1.099999, minBalance: 0.1, isParticipating: false, empty: true },
		{ balance: 1.1, minBalance: 0.1, isParticipating: false, empty: false },
		{ balance: 1.2485, minBalance: 0.2485, isParticipating: false, empty: false },
		{ balance: 1.248499, minBalance: 0.2485, isParticipating: false, empty: true },
		{ balance: 0.249, minBalance: 0.2485, isParticipating: false, empty: true },
		{ balance: 0.1, minBalance: 0.1, isParticipating: true, empty: false },
		{ balance: 0.1, minBalance: undefined, isParticipating: false, empty: true },
		{ balance: 5, minBalance: undefined, isParticipating: false, empty: false },
		{ balance: 0.1, minBalance: null, isParticipating: false, empty: true },
		{ balance: 0.1, minBalance: NaN, isParticipating: false, empty: true },
		{ balance: 5, minBalance: Infinity, isParticipating: false, empty: false }
	])(
		'balance $balance, minimum $minBalance, participating $isParticipating: empty $empty',
		({ empty, ...account }) => {
			expect(isEmptyContract({ ...owner, ...account })).toBe(empty);
		}
	);
});

describe('owner and contracts roll-up', () => {
	it('excludes empty contracts from health while retaining funded idle contracts', () => {
		const funded = online('FUNDED');
		const empty = { ...owner, address: 'EMPTY', contractId: 2, balance: 0.2, minBalance: 0.2 };
		const idle = { ...owner, address: 'IDLE', contractId: 3, balance: 1.1, minBalance: 0.1 };
		const primary = { ...online('OWNER'), contractId: 0 };
		const result = summarize([funded, empty, idle], epoch, primary);
		expect(result.emptyContracts).toBe(1);
		expect(result.healthContractCount).toBe(2);
		expect(result.contractCount).toBe(3);
		expect(result.idleCount).toBe(1);
		expect(result.idleBalance).toBe(1.1);
		expect(result.healthTone).toBe('warn');
		const healthy = summarize([funded, empty], epoch, primary);
		expect(healthy.healthTone).toBe('ok');
		expect(healthy.emptyContracts).toBe(1);
	});
	it('offline owner with 16 contracts counts only the three online balances as current stake', () => {
		const contracts = Array.from({ length: 16 }, (_, i) => ({
			...online(`C${i}`),
			contractId: i + 1,
			isParticipating: i < 3
		}));
		const result = summarize(contracts);
		expect(result.contractCount).toBe(16);
		expect(result.onlineContracts).toBe(3);
		expect(result.stakedOnline).toBe(30000);
		expect(result.idleBalance).toBe(130000);
	});
	it('an account with no contracts still counts its own online stake and blocks once', () => {
		const result = summarize([], { ...epoch, blocks: { OWNER: 1050 } }, online('OWNER'));
		expect(result.contractCount).toBe(0);
		expect(result.onlineAccounts).toBe(1);
	});
	it('an expired key is dangerous even while algod still marks the account online', () => {
		const result = summarize([{ ...online('C0'), voteLastValid: 99 }]);
		expect(result.keyTone).toBe('danger');
		expect(result.keyDays).toBeLessThan(0);
	});
});

it('drained contracts do not count as idle or warn an otherwise healthy owner', () => {
	const drained = { ...owner, address: 'DRAINED', balance: 0.249, minBalance: 0.2485 };
	const result = summarize([drained], epoch, online('OWNER'));
	expect(result.emptyContracts).toBe(1);
	expect(result.healthContractCount).toBe(0);
	expect(result.idleCount).toBe(0);
	expect(result.idleBalance).toBe(0);
	expect(result.healthTone).toBe('ok');
	const funded = summarize([{ ...drained, balance: 5 }]);
	expect(funded.idleCount).toBe(1);
	expect(funded.idleBalance).toBe(5);
});

it('buckets vesting-start years by the loader rule (first window, then funding year) and caps bars at the Locked total', () => {
	const contract = {
		...online('C0'),
		balance: 5,
		details: {
			fundingTime: Date.parse('2026-12-31T00:00:00Z') / 1000,
			lockupPeriod: 0,
			vestingDelay: 2,
			periodSeconds: 86400,
			lockedBalance: 10e6,
			availableForWithdrawal: 0,
			nextVestingDate: null
		}
	} as WalletAccount;
	// Still inside its first window at the test clock: vesting starts at funding + delay (Jan 2, 2027),
	// the same date the loader reports as the next unlock.
	const result = summarize([contract]);
	expect(result.lockedByYear).toEqual([{ year: 2027, amount: 5 }]);
	expect(result.holdings.locked).toBe(5);
	// Past its first window, the zero-lockup shortcut applies: vesting counts from the funding year.
	const started = summarize([
		{
			...contract,
			details: {
				...contract.details!,
				fundingTime: Date.parse('2026-01-05T00:00:00Z') / 1000
			}
		}
	]);
	expect(started.lockedByYear).toEqual([{ year: 2026, amount: 5 }]);
	const delayed = summarize([
		{ ...contract, details: { ...contract.details!, lockupPeriod: 86400 } }
	]);
	expect(delayed.lockedByYear).toEqual([{ year: 2027, amount: 5 }]);
});

it('deduplicates an address used as both owner and contract for stake and blocks', () => {
	const account = online('C0');
	const result = summarize([account], epoch, account);
	expect(result.onlineAccounts).toBe(1);
	expect(result.stakedOnline).toBe(10000);
});
describe('epoch roll-up (epoch rewards on)', () => {
	beforeEach(() => {
		flag.on = true;
	});
	it("offline owner with 16 contracts counts the three online accounts' blocks and expected share", () => {
		const contracts = Array.from({ length: 16 }, (_, i) => ({
			...online(`C${i}`),
			contractId: i + 1,
			isParticipating: i < 3
		}));
		const result = summarize(contracts);
		expect(result.current!.blocks).toBe(3180);
		expect(result.current!.expected).toBe(3000);
		expect(result.current!.ratio).toBeCloseTo(1.06);
		expect(result.current!.reward).toBe(31800);
	});
	it('an account with no contracts still counts its own blocks once', () => {
		const result = summarize([], { ...epoch, blocks: { OWNER: 1050 } }, online('OWNER'));
		expect(result.current!.expected).toBe(1000);
		expect(result.current!.blocks).toBe(1050);
	});
	it('deduplicates an address used as both owner and contract for blocks', () => {
		const account = online('C0');
		const result = summarize([account], epoch, account);
		expect(result.current!.blocks).toBe(1060);
		expect(result.current!.expected).toBe(1000);
	});
	it('early epochs suppress projections and never divide by zero', () => {
		const early = summarize([online('C0')], {
			...epoch,
			networkBlocks: 10,
			blocks: {},
			progress: 0.001
		});
		expect(early.tooEarly).toBe(true);
		expect(early.current!.reward).toBeNull();
		const empty = summarize([online('C0')], {
			...epoch,
			networkBlocks: 0,
			blocks: {},
			progress: 0
		});
		expect(empty.current!.ratio).toBeNull();
		expect(empty.current!.reward).toBeNull();
	});
	it('only complete epochs enter the historical luck and reward totals', () => {
		const result = summarizeWallet({
			owner,
			contracts: [online('C0')],
			current: epoch,
			history: [{ ...epoch, epoch: 103, progress: 1 }, epoch],
			state: 'ready',
			now: Date.parse('2026-10-25T00:00:00Z')
		});
		expect(result.history).toHaveLength(1);
		expect(result.history![0].expected).toBe(1000);
		expect(result.earnedHistory).toBe(21200);
		expect(result.historyRatio).toBeCloseTo(1.06);
	});
});
it('excludes a contract-route owner from liquid holdings', () => {
	const account = {
		...online('C0'),
		details: { lockedBalance: 6000e6, availableForWithdrawal: 0, nextVestingDate: null }
	} as WalletAccount;
	const result = summarizeWallet({
		owner: account,
		contracts: [account],
		current: epoch,
		history: [],
		state: 'ready',
		now: 0,
		tokens: { state: 'ready', lp: 0, other: 0, lpCount: 0, tokenCount: 0 }
	});
	expect(result.holdings.liquid).toBe(0);
	expect(result.holdings.locked).toBe(6000);
	expect(result.holdings.other).toBe(4000);
	expect(result.holdings.total).toBe(10000);
});

it('unknown route ownership withholds the locked/liquid split and total even with successful account and token reads', () => {
	const summary = summarizeWallet({
		owner,
		contracts: [],
		current: null,
		history: [],
		state: 'ready',
		now: Date.now(),
		ownerLookup: 'unavailable',
		tokens: { state: 'ready', lp: 0, other: 0, lpCount: 0, tokenCount: 0 }
	});
	expect(summary.contractsReady).toBe(false);
	expect(summary.holdings.state).toBe('error');
	expect(summary.holdings.liquidKnown).toBe(false);
	expect(summary.holdings.total).toBeNull();
});

// The first import of the overview compiles its whole component tree, which can take
// longer than the default timeout when the full suite runs in parallel.
it('unknown ownership renders unavailable native split in Overview', async () => {
	const { render } = await import('svelte/server');
	const { default: Overview } = await import('$lib/ds/WalletOverview/WalletOverview.svelte');
	const summary = summarizeWallet({
		owner,
		contracts: [],
		current: null,
		history: [],
		state: 'ready',
		now: Date.now(),
		ownerLookup: 'unavailable',
		tokens: { state: 'ready', lp: 0, other: 0, lpCount: 0, tokenCount: 0 }
	});
	const html = render(Overview, {
		props: {
			summary,
			contracts: [],
			current: null,
			pageAddress: 'OWNER',
			accountState: { state: 'read-only' },
			now: Date.now()
		}
	}).body;
	const text = html
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ');
	expect(text).toContain('Locked balance unavailable');
	expect(text).toMatch(/Liquid: Unavailable/);
}, 30000);

describe('node health', () => {
	it('carries no vote or last-block fields', () => {
		const result = summarize([online('C0')]);
		for (const key of ['oldestVoteAt', 'voteTone', 'lastBlock', 'lastBlockAt'])
			expect(result).not.toHaveProperty(key);
	});

	it('reports the online account silent longest and is ok while none is overdue', () => {
		const quiet = {
			...online('C1'),
			health: health({ heartbeat: heartbeat({ silentRounds: 900 }) })
		};
		const result = summarize([online('C0'), quiet], epoch, online('OWNER'));
		expect(result.heartbeat.shown?.silentRounds).toBe(900);
		expect(result.heartbeat.tone).toBe('ok');
		expect(result.heartbeat.overdueCount).toBe(0);
		expect(result.healthTone).toBe('ok');
	});

	it('warns when an online account is overdue', () => {
		const late = {
			...online('C1'),
			health: health({ heartbeat: heartbeat({ silentRounds: 20_000, overdue: true }) })
		};
		const result = summarize([online('C0'), late], epoch, online('OWNER'));
		expect(result.heartbeat.overdueCount).toBe(1);
		expect(result.heartbeat.tone).toBe('warn');
		expect(result.healthTone).toBe('warn');
	});

	it('shows the most overdue account, against its own window, when any is overdue', () => {
		// Large account: 1,200 silent against a 1,000 window (overdue). Small: 5,000 against 50,000.
		const large = {
			...online('C1'),
			health: health({
				heartbeat: heartbeat({ silentRounds: 1200, overdueAfter: 1000, overdue: true })
			})
		};
		const small = {
			...online('C2'),
			health: health({ heartbeat: heartbeat({ silentRounds: 5000, overdueAfter: 50_000 }) })
		};
		const result = summarize([small, large], epoch, online('OWNER'));
		expect(result.heartbeat.overdueCount).toBe(1);
		expect(result.heartbeat.shown?.silentRounds).toBe(1200);
	});

	it('gives no verdict when online stake was unavailable', () => {
		const unknown = {
			...online('C0'),
			health: health({ heartbeat: heartbeat({ overdue: null, overdueAfter: null }) })
		};
		const result = summarize([unknown], epoch, online('OWNER'));
		expect(result.heartbeat.tone).toBe('neutral');
		expect(result.heartbeat.overdueCount).toBe(0);
	});

	it('warns that health is incomplete when an online account was never seen', () => {
		const unseen = { ...online('C0'), health: health({ heartbeat: null }) };
		const result = summarize([unseen], epoch, online('OWNER'));
		expect(result.heartbeat.unknownCount).toBe(1);
		expect(result.healthTone).toBe('warn');
	});

	it('is dangerous when any account is suspended', () => {
		const taken = {
			...owner,
			address: 'C1',
			contractId: 1,
			balance: 500,
			health: health({ eligibility: suspended, heartbeat: null })
		};
		const result = summarize([online('C0'), taken], epoch, online('OWNER'));
		expect(result.suspendedCount).toBe(1);
		expect(result.healthTone).toBe('danger');
	});

	it('lists the owner, online contracts and suspended contracts for eligibility', () => {
		const idle = {
			...owner,
			address: 'IDLE',
			contractId: 3,
			balance: 500,
			health: health({ eligibility: null })
		};
		const taken = {
			...owner,
			address: 'TAKEN',
			contractId: 2,
			balance: 500,
			health: health({ eligibility: suspended })
		};
		const result = summarize([{ ...online('C1'), contractId: 1 }, taken, idle], epoch, {
			...owner,
			health: health()
		});
		expect(result.eligibilityRows.map((row) => [row.address, row.contractId])).toEqual([
			['OWNER', null],
			['C1', 1],
			['TAKEN', 2]
		]);
		expect(result.eligibilityRows[0].eligibility).toBe(registered);
		expect(result.eligibilityRows[2].eligibility).toBe(suspended);
	});

	it('lists an online contract with unread eligibility as unavailable, not dropped', () => {
		const unread = { ...online('C1'), health: health({ eligibility: null }) };
		const result = summarizeWallet({
			owner: null,
			contracts: [unread],
			current: epoch,
			history: [],
			state: 'ready',
			now: 0
		});
		expect(result.eligibilityRows).toEqual([{ address: 'C1', contractId: 1, eligibility: null }]);
	});

	it('lists a contract supplied twice once', () => {
		const c1 = { ...online('C1'), contractId: 1 };
		const result = summarize([c1, { ...c1 }], epoch, owner);
		expect(result.eligibilityRows.map((row) => row.address)).toEqual(['OWNER', 'C1']);
	});
});
