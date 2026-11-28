import { describe, expect, it } from 'vitest';
import { epochAt, epochRange } from '$lib/epochRewards/calendar';
import {
	REALTIME_ONLY_FROM,
	transitionPhase,
	countdownText,
	isNodeAccount,
	ineligibleNodeAccounts,
	BALANCE_RULE,
	bannerText,
	warningText,
	BANNER_BUTTON,
	reasonsText
} from './transition';

describe('real-time rewards transition', () => {
	it('starts immediately after the final Wednesday-to-Tuesday epoch', () => {
		const final = epochRange(epochAt(new Date(Date.UTC(2026, 11, 2))));
		expect(final.start.toISOString()).toBe('2026-12-02T00:00:00.000Z');
		expect(REALTIME_ONLY_FROM).toBe(final.end.getTime() + 1);
	});
	it.each([
		[-1, 'before'],
		[0, 'after'],
		[1, 'after']
	] as const)('uses the exact boundary at offset %i ms', (offset, expected) => {
		expect(transitionPhase(REALTIME_ONLY_FROM + offset)).toBe(expected);
	});
	it.each([
		[(6 * 24 + 3) * 3600, '6d 3h left'],
		[3 * 3600 + 12 * 60, '3h 12m left'],
		[12 * 60, '12m left'],
		[30, 'less than a minute left'],
		[0, null],
		[-1, null]
	])('formats %i seconds remaining', (seconds, expected) => {
		expect(countdownText(REALTIME_ONLY_FROM - Number(seconds) * 1000)).toBe(expected);
	});
	it('floors countdown units', () => {
		expect(countdownText(REALTIME_ONLY_FROM - (12 * 60 + 59) * 1000)).toBe('12m left');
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
		expect(bannerText('before')).toBe(
			'Weekly rewards end December 8. To keep earning, your account must be eligible for real-time rewards.'
		);
		expect(bannerText('after')).toBe(
			'Weekly rewards have ended. Only accounts eligible for real-time rewards earn now.'
		);
		expect(BANNER_BUTTON).toBe('Check my account');
		expect(warningText('This account', 'before')).toBe(
			"This account won't earn rewards after December 8 unless it's eligible for real-time rewards."
		);
		expect(warningText('This account', 'after')).toBe(
			"This account isn't earning real-time rewards."
		);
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
