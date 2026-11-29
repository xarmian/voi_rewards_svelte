import { EPOCH_REWARDS_ENABLED } from '$lib/epochRewards/config';
import { BLOCK_REWARD_MIN_MICROVOI, BLOCK_REWARD_MAX_MICROVOI } from './blockRewardConstants';
import { BLOCK_REWARD_REASON_SHORT, type BlockRewardStatus } from './blockRewardStatus';

/** The short reasons, as a sentence to follow a warning: "Why: Offline, Keys expired." */
export function reasonsText(status: BlockRewardStatus): string {
	return `Why: ${status.reasons.map(({ code }) => BLOCK_REWARD_REASON_SHORT[code]).join(', ')}.`;
}

/** First instant of real-time-only rewards: the end of the final weekly epoch (2026-12-02 to 2026-12-08). */
export const REALTIME_ONLY_FROM = Date.UTC(2026, 11, 9);
export type TransitionPhase = 'before' | 'after';

export function transitionPhase(now: number): TransitionPhase {
	return now < REALTIME_ONLY_FROM ? 'before' : 'after';
}

/** Floors the remaining time; minutes are shown only under one day. */
export function countdownText(now: number): string | null {
	if (transitionPhase(now) === 'after') return null;
	const minutes = Math.floor((REALTIME_ONLY_FROM - now) / 60000);
	if (minutes < 1) return 'less than a minute left';
	const hours = Math.floor(minutes / 60);
	if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h left`;
	if (hours > 0) return `${hours}h ${minutes % 60}m left`;
	return `${minutes}m left`;
}

/** A node is online or still holds participation keys, including suspended/expired keys. */
export function isNodeAccount(account: {
	isParticipating: boolean;
	voteLastValid: number | null;
}): boolean {
	return account.isParticipating || account.voteLastValid !== null;
}

/** Known unregistered nodes, owner first. Unknown eligibility and plain holders are excluded. */
export function ineligibleNodeAccounts<
	T extends {
		isParticipating: boolean;
		voteLastValid: number | null;
		health?: { eligibility: { status: BlockRewardStatus } | null } | null;
	}
>(owner: T | null, contracts: T[]): T[] {
	return [...(owner ? [owner] : []), ...contracts].filter(
		(account) => isNodeAccount(account) && account.health?.eligibility?.status.registered === false
	);
}

export const BANNER_BUTTON = 'Check my account';
export function bannerText(phase: TransitionPhase): string {
	return phase === 'before'
		? 'Weekly rewards end December 8. To keep earning, your account must be eligible for real-time rewards.'
		: 'Weekly rewards have ended. Only accounts eligible for real-time rewards earn now.';
}

export function warningText(name: string, phase: TransitionPhase): string {
	return phase === 'before'
		? `${name} won't earn rewards after December 8 unless it's eligible for real-time rewards.`
		: `${name} isn't earning real-time rewards.`;
}

export const BALANCE_RANGE = `${(BLOCK_REWARD_MIN_MICROVOI / 1e6).toLocaleString('en-US')} to ${(BLOCK_REWARD_MAX_MICROVOI / 1e6).toLocaleString('en-US')} VOI`;
const balanceRange = BALANCE_RANGE.replace(' to ', ' and ');
export const BALANCE_LABEL = `Balance between ${balanceRange}`;
export const BALANCE_RULE = `Eligibility needs an account balance between ${balanceRange}.`;

/** Once weekly rewards are disabled, stale clocks cannot restore transition copy. */
export function rewardsPhase(now: number): TransitionPhase {
	return EPOCH_REWARDS_ENABLED ? transitionPhase(now) : 'after';
}
export function bannerMode({
	warning,
	dismissed
}: {
	warning: boolean;
	dismissed: boolean;
}): 'warning' | 'notice' | null {
	return warning ? 'warning' : EPOCH_REWARDS_ENABLED && !dismissed ? 'notice' : null;
}
