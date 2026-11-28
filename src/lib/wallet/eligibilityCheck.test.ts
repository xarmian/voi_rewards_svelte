import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { modelsv2 } from 'algosdk';
import type { LockContract } from '$lib/data/types';
import { getSupplyInfo, requireAccountInfo } from '$lib/stores/accounts';
import { getLockContractByAddress, getLockContractsByOwner } from '$lib/services/lockvest';
import { algodClient } from '$lib/utils/algod';
import { contractIncentiveOf } from '$lib/chain/keyreg';
import { BLOCK_REWARD_MIN_MICROVOI } from '$lib/rewards/blockRewardConstants';
import { BLOCK_REWARD_STATUS_TEXT } from '$lib/rewards/blockRewardStatus';
import { BALANCE_RULE } from '$lib/rewards/transition';
import { checkEligibility } from './eligibilityCheck';

vi.mock('$lib/stores/accounts', () => ({ getSupplyInfo: vi.fn(), requireAccountInfo: vi.fn() }));
vi.mock('$lib/services/lockvest', () => ({
	getLockContractByAddress: vi.fn(),
	getLockContractsByOwner: vi.fn()
}));
vi.mock('$lib/utils/algod', () => ({ algodClient: { getApplicationByID: vi.fn() } }));
vi.mock('$lib/chain/keyreg', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/chain/keyreg')>()),
	contractIncentiveOf: vi.fn()
}));

const address = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
const lock = { contractId: 7, contractAddress: 'contract', global_owner: address } as LockContract;
const program = new Uint8Array([1, 2]);
const appRead = vi.fn();
function account(overrides: Partial<modelsv2.Account> = {}): modelsv2.Account {
	return {
		address,
		status: 'Online',
		incentiveEligible: true,
		amount: BigInt(BLOCK_REWARD_MIN_MICROVOI),
		round: 10000n,
		lastProposed: 9990,
		lastHeartbeat: 9995,
		participation: { voteLastValid: 20000n },
		...overrides
	} as modelsv2.Account;
}

beforeEach(() => {
	vi.resetAllMocks();
	vi.mocked(getSupplyInfo).mockResolvedValue({
		'current-round': 10000,
		'online-money': BLOCK_REWARD_MIN_MICROVOI * 10,
		'total-money': BLOCK_REWARD_MIN_MICROVOI * 20,
		'blacklisted-money': 0
	});
	vi.mocked(requireAccountInfo).mockResolvedValue(account());
	vi.mocked(getLockContractByAddress).mockResolvedValue(null);
	vi.mocked(getLockContractsByOwner).mockResolvedValue([]);
	appRead.mockResolvedValue({ params: { approvalProgram: program } });
	vi.mocked(algodClient.getApplicationByID).mockReturnValue({
		do: appRead
	} as unknown as ReturnType<typeof algodClient.getApplicationByID>);
	vi.mocked(contractIncentiveOf).mockImplementation(async (read) => {
		try {
			return (await read())?.length ? 'capable' : 'unverified';
		} catch {
			return 'unverified';
		}
	});
});

describe('checkEligibility', () => {
	it('checks an eligible online account and all four checklist lines', async () => {
		const result = await checkEligibility(address);
		expect(result.contracts).toBe('ready');
		expect(result.accounts).toHaveLength(1);
		expect(result.accounts[0]).toMatchObject({
			address,
			owner: address,
			contractId: null,
			isNode: true,
			status: { registered: true }
		});
		expect(result.accounts[0].lines.map(({ key, ok }) => [key, ok])).toEqual([
			['online', true],
			['fee', true],
			['balance', true],
			['health', true]
		]);
		expect(result.accounts[0].lines[3].detail).toMatch(/^Last seen .* ago\.$/);
	});
	it('links an online account without the fee to its wallet', async () => {
		vi.mocked(requireAccountInfo).mockResolvedValue(account({ incentiveEligible: false }));
		const { accounts } = await checkEligibility(address);
		expect(accounts[0].lines[1]).toMatchObject({
			ok: false,
			detail: BLOCK_REWARD_STATUS_TEXT['not-opted-in'],
			fix: { text: 'Re-register with the 2 VOI fee', href: `/wallet/${address}` }
		});
	});
	it('offers key renewal for an offline node with expired keys', async () => {
		vi.mocked(requireAccountInfo).mockResolvedValue(
			account({
				status: 'Offline',
				incentiveEligible: false,
				participation: { voteLastValid: 1n } as modelsv2.AccountParticipation
			})
		);
		const { accounts } = await checkEligibility(address);
		expect(accounts[0].lines[0]).toMatchObject({
			ok: false,
			fix: { text: 'Renew participation keys', href: `/wallet/${address}` }
		});
		expect(accounts[0].lines[3]).toMatchObject({
			ok: null,
			detail: 'Health shows once the account is online.'
		});
	});
	it('explains a balance below the minimum', async () => {
		vi.mocked(requireAccountInfo).mockResolvedValue(
			account({ amount: BigInt(BLOCK_REWARD_MIN_MICROVOI - 1) })
		);
		const { accounts } = await checkEligibility(address);
		expect(accounts[0].lines[2].ok).toBe(false);
		expect(accounts[0].lines[2].detail).toContain(BALANCE_RULE);
	});
	it('links overdue nodes to the guide', async () => {
		vi.mocked(requireAccountInfo).mockResolvedValue(account({ lastProposed: 1, lastHeartbeat: 2 }));
		const { accounts } = await checkEligibility(address);
		expect(accounts[0].lines[3]).toMatchObject({
			ok: false,
			fix: { text: 'Node setup guide', href: '/how_to_node' }
		});
		expect(accounts[0].lines[3].detail).toContain(
			'It has been silent longer than expected; check the node is running and synced.'
		);
	});
	it('fails health for a silent online node even without the incentive fee', async () => {
		vi.mocked(requireAccountInfo).mockResolvedValue(
			account({ incentiveEligible: false, lastProposed: 1, lastHeartbeat: 2 })
		);
		const { accounts } = await checkEligibility(address);
		expect(accounts[0].lines[3]).toMatchObject({
			ok: false,
			fix: { text: 'Node setup guide', href: '/how_to_node' }
		});
		expect(accounts[0].lines[3].detail).toContain(
			'It has been silent longer than expected; check the node is running and synced.'
		);
	});
	it('checks only a pasted contract and links fixes to its owner', async () => {
		vi.mocked(getLockContractByAddress).mockResolvedValue(lock);
		vi.mocked(requireAccountInfo).mockResolvedValue(account({ incentiveEligible: false }));
		const { accounts } = await checkEligibility(lock.contractAddress);
		expect(accounts).toHaveLength(1);
		expect(accounts[0]).toMatchObject({
			address: lock.contractAddress,
			contractId: 7,
			owner: address
		});
		expect(accounts[0].lines[1].fix?.href).toBe(`/wallet/${address}#contracts`);
		expect(getLockContractsByOwner).not.toHaveBeenCalled();
		expect(algodClient.getApplicationByID).toHaveBeenCalledWith(7);
		expect(appRead).toHaveBeenCalledOnce();
	});
	it('uses the engine contract reason without a fee fix for an incapable program', async () => {
		vi.mocked(getLockContractByAddress).mockResolvedValue(lock);
		vi.mocked(contractIncentiveOf).mockResolvedValue('incapable');
		vi.mocked(requireAccountInfo).mockResolvedValue(account({ incentiveEligible: false }));
		const { accounts } = await checkEligibility(lock.contractAddress);
		expect(accounts[0].status.reasons).toContainEqual({
			code: 'contract',
			text: BLOCK_REWARD_STATUS_TEXT.contract
		});
		expect(accounts[0].lines[1]).toMatchObject({
			ok: false,
			detail: BLOCK_REWARD_STATUS_TEXT.contract
		});
		expect(accounts[0].lines[1].fix).toBeUndefined();
	});
	it.each([undefined, new Uint8Array()])(
		'does not register a contract whose program is absent or empty (%s)',
		async (approvalProgram) => {
			vi.mocked(getLockContractByAddress).mockResolvedValue(lock);
			appRead.mockResolvedValue({ params: { approvalProgram } });
			const { accounts } = await checkEligibility(lock.contractAddress);
			expect(accounts[0].status).toMatchObject({
				registered: false,
				reasons: [{ code: 'contract' }]
			});
		}
	);
	it('rejects a contract program read failure', async () => {
		vi.mocked(getLockContractByAddress).mockResolvedValue(lock);
		appRead.mockRejectedValue(new Error('unavailable'));
		await expect(checkEligibility(lock.contractAddress)).rejects.toThrow('unavailable');
	});
	it('keeps the owner before its contracts', async () => {
		vi.mocked(getLockContractsByOwner).mockResolvedValue([lock]);
		const { accounts } = await checkEligibility(address);
		expect(accounts.map((entry) => entry.address)).toEqual([address, lock.contractAddress]);
	});
	it.each(['program', 'account'])(
		'keeps the owner and other contracts when one %s read fails',
		async (read) => {
			const otherLock = { ...lock, contractId: 8, contractAddress: 'other-contract' };
			vi.mocked(getLockContractsByOwner).mockResolvedValue([lock, otherLock]);
			if (read === 'program') {
				appRead.mockRejectedValueOnce(new Error('program unavailable'));
			} else {
				vi.mocked(requireAccountInfo).mockImplementation(async (requestedAddress) => {
					if (requestedAddress === lock.contractAddress) throw new Error('account unavailable');
					return account();
				});
			}
			const result = await checkEligibility(address);
			expect(result.contracts).toBe('unavailable');
			expect(result.accounts.map((entry) => entry.address)).toEqual([
				address,
				otherLock.contractAddress
			]);
		}
	);
	it.each([
		['identical', { ...lock }],
		['conflicting', { ...lock, contractAddress: 'later-contract' }]
	] as const)('reads only the first of %s duplicate contract rows', async (_, duplicate) => {
		vi.mocked(getLockContractsByOwner).mockResolvedValue([lock, duplicate]);
		const { accounts } = await checkEligibility(address);
		expect(accounts.map((entry) => entry.address)).toEqual([address, lock.contractAddress]);
		expect(requireAccountInfo).toHaveBeenCalledTimes(2);
		expect(appRead).toHaveBeenCalledOnce();
	});
	it.each(['address', 'owner'])(
		'keeps the account when the %s contract lookup fails',
		async (lookup) => {
			vi.mocked(
				lookup === 'address' ? getLockContractByAddress : getLockContractsByOwner
			).mockRejectedValue(new Error('unavailable'));
			const result = await checkEligibility(address);
			expect(result.contracts).toBe('unavailable');
			expect(result.accounts).toHaveLength(1);
			expect(result.accounts[0].address).toBe(address);
		}
	);
	it('rejects an owner account read failure even when its contract can be read', async () => {
		vi.mocked(getLockContractsByOwner).mockResolvedValue([lock]);
		vi.mocked(requireAccountInfo).mockImplementation(async (requestedAddress) => {
			if (requestedAddress === address) throw new Error('account unavailable');
			return account();
		});
		await expect(checkEligibility(address)).rejects.toThrow('account unavailable');
	});
	it('rejects unavailable supply', async () => {
		vi.mocked(getSupplyInfo).mockResolvedValue(null);
		await expect(checkEligibility(address)).rejects.toThrow();
	});
	it('gives a plain holder the setup guide and unknown health', async () => {
		vi.mocked(requireAccountInfo).mockResolvedValue(
			account({ status: 'Offline', participation: undefined })
		);
		const { accounts } = await checkEligibility(address);
		expect(accounts[0].isNode).toBe(false);
		expect(accounts[0].lines[0]).toMatchObject({
			ok: false,
			fix: { text: 'Set up a node', href: '/how_to_node' }
		});
		expect(accounts[0].lines[3].ok).toBeNull();
	});
});
