import { describe, expect, it } from 'vitest';
import * as transition from './transition';
import {
	isNodeAccount,
	ineligibleNodeAccounts,
	BALANCE_RULE,
	warningText,
	reasonsText
} from './transition';

describe('real-time rewards transition', () => {
	it('has no weekly-to-real-time phase or countdown left', () => {
		for (const name of [
			'REALTIME_ONLY_FROM',
			'transitionPhase',
			'rewardsPhase',
			'countdownText',
			'bannerText',
			'BANNER_BUTTON',
			'bannerMode'
		])
			expect(transition, name).not.toHaveProperty(name);
	});
	it.each([
		[true, null, true],
		[false, 42, true],
		[false, null, false]
	] as const)(
		'identifies node participation %s / %s',
		(isParticipating, voteLastValid, expected) => {
			expect(isNodeAccount({ isParticipating, voteLastValid })).toBe(expected);
		}
	);
	it('includes only known unregistered nodes, owner first', () => {
		const owner = {
			isParticipating: true,
			voteLastValid: 42,
			health: { eligibility: { status: { registered: true, reasons: [] } } }
		};
		const contract = {
			...owner,
			health: { eligibility: { status: { registered: false, reasons: [] } } }
		};
		const unknown = { ...contract, health: { eligibility: null } };
		const holder = { ...contract, isParticipating: false, voteLastValid: null };
		expect(ineligibleNodeAccounts(owner, [contract, unknown, holder])).toEqual([contract]);
		expect(ineligibleNodeAccounts(null, [unknown, holder])).toEqual([]);
		const unregisteredOwner = { ...contract };
		expect(ineligibleNodeAccounts(unregisteredOwner, [contract])).toEqual([
			unregisteredOwner,
			contract
		]);
	});
	it('shares the approved copy and formatted balance rule', () => {
		expect(warningText('This account')).toBe("This account isn't earning real-time rewards.");
		expect(BALANCE_RULE).toBe(
			'Eligibility needs an account balance between 30,000 and 70,000,000 VOI.'
		);
	});
	it('lists short reasons as a sentence after a warning', () => {
		expect(
			reasonsText({
				registered: false,
				reasons: [
					{ code: 'not-opted-in', text: '' },
					{ code: 'below-range', text: '' }
				]
			})
		).toBe('Why: No incentive fee, Below 30,000 VOI.');
	});
});
