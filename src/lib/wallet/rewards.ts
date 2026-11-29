import { finite } from '$lib/home/headline';
import { requireAccountInfo } from '$lib/stores/accounts';
import type { EpochRewardsState } from '$lib/epochRewards';
import { boundedRead, type Source } from './read';

export type RewardAccount = { balance: number; online: boolean };
/** The rewards tab's sources; the epoch ones are present only while epoch rewards are on. */
export type RewardsState = {
	account: Source<RewardAccount>;
} & Partial<EpochRewardsState>;
export function createRewardsState(): RewardsState {
	return { account: { state: 'loading' } };
}
export const record = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === 'object' && !Array.isArray(value);
export function count(value: unknown): number {
	const number = finite(value);
	if (number === null || !Number.isSafeInteger(number) || number < 0)
		throw new Error('Invalid block count');
	return number;
}
export async function json(url: string, force = false): Promise<unknown> {
	return boundedRead(
		fetch(url, { cache: force ? 'no-store' : 'default', signal: AbortSignal.timeout(15000) }).then(
			async (response) => {
				if (!response.ok) throw new Error(`Request failed: HTTP ${response.status}`);
				const result: unknown = await response.json();
				if (record(result) && 'error' in result) throw new Error('Source unavailable');
				return result;
			}
		)
	);
}
export async function loadRewardAccount(address: string, force = false): Promise<RewardAccount> {
	const raw = await boundedRead(requireAccountInfo(address, { force }));
	const amount = Number(raw.amount);
	if (
		raw.amount == null ||
		(typeof raw.amount === 'string' && !String(raw.amount).trim()) ||
		!Number.isFinite(amount) ||
		amount < 0 ||
		typeof raw.status !== 'string'
	)
		throw new Error('Account balance unavailable');
	return { balance: amount / 1e6, online: raw.status === 'Online' };
}
