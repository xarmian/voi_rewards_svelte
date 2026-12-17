import { describe, expect, it } from 'vitest';
import {
	BLOCK_REWARD_LOOKBACK_NOTE,
	BLOCK_REWARD_NOT_REGISTERED_TEXT,
	BLOCK_REWARD_REASON_SHORT,
	BLOCK_REWARD_STATUS_TEXT,
	BLOCK_REWARDS_PAUSED_TEXT,
	BLOCK_REWARDS_UNKNOWN_TEXT,
	blockRewardContractOf,
	blockRewardFunding,
	blockRewardStatus,
	canFixByRegistering,
	type BlockRewardAccount,
	type BlockRewardContract
} from './blockRewardStatus';

const account = (overrides: Partial<BlockRewardAccount> = {}): BlockRewardAccount => ({
	status: 'Online',
	incentiveEligible: true,
	amount: 100_000_000_000n,
	round: 1000n,
	participation: { voteLastValid: 5000n },
	...overrides
});
const codes = (value: BlockRewardAccount, contract: BlockRewardContract = null) =>
	blockRewardStatus(value, { contract }).reasons.map((reason) => reason.code);

describe('blockRewardStatus', () => {
	it('registers an online, eligible, in-range account with live keys', () => {
		expect(blockRewardStatus(account(), { contract: null })).toEqual({
			registered: true,
			reasons: []
		});
	});

	it('treats both balance bounds as inclusive', () => {
		expect(blockRewardStatus(account({ amount: 30_000_000_000n }), { contract: null })).toEqual({
			registered: true,
			reasons: []
		});
		expect(
			blockRewardStatus(account({ amount: 70_000_000_000_000n }), { contract: null }).registered
		).toBe(true);
		expect(codes(account({ amount: 29_999_999_999n }))).toEqual(['below-range']);
		expect(codes(account({ amount: 70_000_000_000_001n }))).toEqual(['above-range']);
	});

	it('accepts number inputs', () => {
		expect(
			blockRewardStatus(
				account({ amount: 30_000_000_000, round: 10, participation: { voteLastValid: 10 } }),
				{ contract: null }
			).registered
		).toBe(true);
	});

	it('reports a suspended account', () => {
		expect(codes(account({ status: 'Offline', incentiveEligible: false }))).toEqual(['suspended']);
		expect(codes(account({ status: 'Offline', incentiveEligible: undefined }))).toEqual([
			'suspended'
		]);
	});

	it('reports an offline account', () => {
		expect(codes(account({ status: 'Offline', participation: undefined }))).toEqual(['offline']);
		expect(codes(account({ status: 'Offline', participation: null }))).toEqual(['offline']);
		expect(codes(account({ status: 'Offline' }))).toEqual(['offline']);
	});

	it('reports an online account without the incentive fee', () => {
		expect(codes(account({ incentiveEligible: false }))).toEqual(['not-opted-in']);
		expect(codes(account({ incentiveEligible: undefined }))).toEqual(['not-opted-in']);
	});

	it('reports expired participation keys', () => {
		expect(codes(account({ participation: { voteLastValid: 999n } }))).toEqual(['keys-expired']);
		expect(codes(account({ participation: { voteLastValid: 1000n } }))).toEqual([]);
	});

	it('falls back to offline for an online account with no participation', () => {
		expect(codes(account({ participation: undefined }))).toEqual(['offline']);
	});

	it('lists every applying reason in order', () => {
		expect(
			codes(
				account({
					incentiveEligible: false,
					participation: { voteLastValid: 10n },
					amount: 1_000_000n
				})
			)
		).toEqual(['not-opted-in', 'keys-expired', 'below-range']);
		expect(
			codes(account({ status: 'Offline', incentiveEligible: false, amount: 1n }), 'incapable')
		).toEqual(['contract', 'suspended', 'below-range']);
	});

	it('never registers an incapable contract', () => {
		const status = blockRewardStatus(account(), { contract: 'incapable' });
		expect(status.registered).toBe(false);
		expect(status.reasons).toEqual([{ code: 'contract', text: BLOCK_REWARD_STATUS_TEXT.contract }]);
	});

	it('evaluates a capable contract exactly like an account', () => {
		expect(blockRewardStatus(account(), { contract: 'capable' })).toEqual({
			registered: true,
			reasons: []
		});
		for (const value of [
			account({ incentiveEligible: false }),
			account({ status: 'Offline', incentiveEligible: false }),
			account({ participation: { voteLastValid: 10n } }),
			account({ amount: 1n })
		])
			expect(codes(value, 'capable')).toEqual(codes(value, null));
		expect(codes(account({ incentiveEligible: false }), 'capable')).toEqual(['not-opted-in']);
	});

	it('reads a contract of unknown capability as incapable', () => {
		expect(blockRewardContractOf(null)).toBeNull();
		expect(blockRewardContractOf('capable')).toBe('capable');
		for (const incentive of ['checking', 'incapable', 'unverified'] as const)
			expect(blockRewardContractOf(incentive)).toBe('incapable');
		expect(codes(account(), blockRewardContractOf('unverified'))).toEqual(['contract']);
	});

	it('attaches the exact text to each reason', () => {
		const status = blockRewardStatus(account({ incentiveEligible: false, amount: 1n }), {
			contract: null
		});
		expect(status.reasons).toEqual([
			{ code: 'not-opted-in', text: 'Online without the 2 VOI incentive fee.' },
			{
				code: 'below-range',
				text: 'Balance below 30,000 VOI: no real-time block rewards while outside this range.'
			}
		]);
	});

	it('uses the exact texts', () => {
		expect(BLOCK_REWARD_STATUS_TEXT).toEqual({
			registered: 'Registered for real-time block rewards',
			suspended: 'Taken offline for missing proposals (suspended).',
			'not-opted-in': 'Online without the 2 VOI incentive fee.',
			offline: 'Account is offline.',
			'keys-expired': 'Participation keys expired.',
			'below-range':
				'Balance below 30,000 VOI: no real-time block rewards while outside this range.',
			'above-range':
				'Balance above 70,000,000 VOI: no real-time block rewards while outside this range.',
			contract:
				"This contract's program can't register for real-time block rewards, so it earns no rewards until it is upgraded."
		});
		expect(BLOCK_REWARD_NOT_REGISTERED_TEXT).toBe('Not registered for real-time block rewards');
		expect(BLOCK_REWARD_REASON_SHORT).toEqual({
			contract: 'Contract not upgraded',
			suspended: 'Suspended',
			'not-opted-in': 'No incentive fee',
			offline: 'Offline',
			'keys-expired': 'Keys expired',
			'below-range': 'Below 30,000 VOI',
			'above-range': 'Above 70,000,000 VOI'
		});
		expect(BLOCK_REWARD_LOOKBACK_NOTE).toBe(
			'Changes take effect after about 320 rounds (~15 minutes).'
		);
		expect(BLOCK_REWARDS_PAUSED_TEXT).toBe(
			'Real-time block rewards are paused until the fee sink is refilled.'
		);
		expect(BLOCK_REWARDS_UNKNOWN_TEXT).toBe('Real-time block reward status unavailable');
	});

	it('contains no forbidden wording', () => {
		for (const text of [
			...Object.values(BLOCK_REWARD_STATUS_TEXT),
			...Object.values(BLOCK_REWARD_REASON_SHORT),
			BLOCK_REWARD_LOOKBACK_NOTE,
			BLOCK_REWARDS_PAUSED_TEXT,
			BLOCK_REWARDS_UNKNOWN_TEXT
		])
			expect(text).not.toMatch(/payout/i);
	});
});

describe('canFixByRegistering', () => {
	it.each([
		['suspended', true],
		['not-opted-in', true],
		['offline', true],
		['keys-expired', true],
		['below-range', false],
		['contract', false]
	] as const)('checks whether registration can fix %s', (code, fixable) => {
		expect(
			canFixByRegistering({
				registered: false,
				reasons: [{ code, text: BLOCK_REWARD_STATUS_TEXT[code] }]
			})
		).toBe(fixable);
	});

	it('does not suggest registration for a registered account', () => {
		expect(canFixByRegistering({ registered: true, reasons: [] })).toBe(false);
	});
});

describe('blockRewardFunding', () => {
	it('is paused when spendable is below the bonus', () => {
		expect(blockRewardFunding({ amount: 1_100n, minBalance: 100n }, 1_001n)).toBe('paused');
		expect(blockRewardFunding({ amount: 1_100, minBalance: 100 }, 1_001)).toBe('paused');
	});

	it('is funded when spendable equals or exceeds the bonus', () => {
		expect(blockRewardFunding({ amount: 1_100n, minBalance: 100n }, 1_000n)).toBe('funded');
		expect(blockRewardFunding({ amount: 5_000, minBalance: 100 }, 1_000)).toBe('funded');
	});

	it('is unknown without a sink or a bonus', () => {
		expect(blockRewardFunding(null, 1_000n)).toBe('unknown');
		expect(blockRewardFunding({ amount: 1_100n, minBalance: 100n }, null)).toBe('unknown');
	});
});
