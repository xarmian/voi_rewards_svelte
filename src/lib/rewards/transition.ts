import { BLOCK_REWARD_MIN_MICROVOI, BLOCK_REWARD_MAX_MICROVOI } from './blockRewardConstants';
import { BLOCK_REWARD_REASON_SHORT, type BlockRewardStatus } from './blockRewardStatus';

/** The short reasons, as a sentence to follow a warning: "Why: Offline, Keys expired." */
export function reasonsText(status: BlockRewardStatus): string {
	return `Why: ${status.reasons.map(({ code }) => BLOCK_REWARD_REASON_SHORT[code]).join(', ')}.`;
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

export function warningText(name: string): string {
	return `${name} isn't earning real-time rewards.`;
}

export const BALANCE_RANGE = `${(BLOCK_REWARD_MIN_MICROVOI / 1e6).toLocaleString('en-US')} to ${(BLOCK_REWARD_MAX_MICROVOI / 1e6).toLocaleString('en-US')} VOI`;
const balanceRange = BALANCE_RANGE.replace(' to ', ' and ');
export const BALANCE_LABEL = `Balance between ${balanceRange}`;
export const BALANCE_RULE = `Eligibility needs an account balance between ${balanceRange}.`;
