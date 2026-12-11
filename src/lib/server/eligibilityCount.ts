import type { modelsv2 } from 'algosdk';
import {
	BLOCK_REWARD_MAX_MICROVOI,
	BLOCK_REWARD_MIN_MICROVOI
} from '$lib/rewards/blockRewardConstants';
import { blockRewardStatus } from '$lib/rewards/blockRewardStatus';
import { algodClient, algodIndexer } from '$lib/utils/algod';
import { UPSTREAM_TIMEOUT_MS, withDeadline } from './fetchWithTimeout';

export const COUNT_DEADLINE_MS = 20_000;

export type EligibilityCount = {
	asOf: string;
	round: number;
	online: number;
	/** Online accounts with the incentive flag, whatever their balance or keys. */
	eligible: number;
	inBand: number;
	/** Accounts registered for block rewards now; the figures below cover the same accounts. */
	eligibleInBand: number;
	/** Balances of every online account, in micro-VOI. */
	onlineStake: number;
	eligibleStake: number;
	eligibleAddresses: string[];
};

type Account = Pick<
	modelsv2.Account,
	'amount' | 'round' | 'status' | 'incentiveEligible' | 'participation'
>;
type AccountSearch = {
	onlineOnly(value: boolean): AccountSearch;
	exclude(value: string): AccountSearch;
	limit(value: number): AccountSearch;
	nextToken(value: string): AccountSearch;
	do(
		headers?: Record<string, string>,
		options?: { signal?: AbortSignal }
	): Promise<{ accounts: { address: string }[]; nextToken?: string }>;
};
type Dependencies = {
	signal?: AbortSignal;
	indexer?: { searchAccounts(): AccountSearch };
	algod?: {
		accountInformation(address: string): {
			exclude(value: string): {
				do(headers?: Record<string, string>, options?: { signal?: AbortSignal }): Promise<Account>;
			};
		};
	};
};

// SDK requests may ignore cancellation; bound our wait and detach the listener on settlement.
async function withAbort<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
	signal.throwIfAborted();
	let onAbort: () => void = () => {};
	try {
		const aborted = new Promise<never>((_, reject) => {
			onAbort = () => reject(signal.reason);
			signal.addEventListener('abort', onAbort, { once: true });
		});
		return await Promise.race([aborted, run()]);
	} finally {
		signal.removeEventListener('abort', onAbort);
	}
}

export async function countEligibility({
	indexer = algodIndexer,
	algod = algodClient,
	signal: caller
}: Dependencies = {}): Promise<EligibilityCount> {
	const stop = new AbortController();
	const signal = AbortSignal.any(caller ? [caller, stop.signal] : [stop.signal]);
	function read<T>(run: (signal: AbortSignal) => Promise<T>) {
		return withDeadline((deadline) => {
			const combined = AbortSignal.any([signal, deadline]);
			return withAbort(() => run(combined), combined);
		}, UPSTREAM_TIMEOUT_MS);
	}
	async function retryDelay() {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await withAbort(
				() => new Promise<void>((resolve) => (timer = setTimeout(resolve, 500))),
				AbortSignal.any([signal])
			);
		} finally {
			clearTimeout(timer);
		}
	}
	const addresses: string[] = [];
	let nextToken: string | undefined;
	do {
		const query = indexer.searchAccounts().onlineOnly(true).exclude('all').limit(1000);
		if (nextToken) query.nextToken(nextToken);
		const page = await read((signal) => query.do(undefined, { signal }));
		addresses.push(...page.accounts.map(({ address }) => address));
		nextToken = page.nextToken;
		if (page.accounts.length === 0) break;
	} while (nextToken);

	const count: EligibilityCount = {
		asOf: '',
		round: 0,
		online: 0,
		eligible: 0,
		inBand: 0,
		eligibleInBand: 0,
		onlineStake: 0,
		eligibleStake: 0,
		eligibleAddresses: []
	};
	let onlineStake = 0n;
	let eligibleStake = 0n;
	const min = BigInt(BLOCK_REWARD_MIN_MICROVOI);
	const max = BigInt(BLOCK_REWARD_MAX_MICROVOI);
	let cursor = 0;
	async function worker() {
		while (!signal.aborted && cursor < addresses.length) {
			const address = addresses[cursor++];
			let account: Account;
			try {
				try {
					account = await read((signal) =>
						algod.accountInformation(address).exclude('all').do(undefined, { signal })
					);
				} catch {
					await retryDelay();
					account = await read((signal) =>
						algod.accountInformation(address).exclude('all').do(undefined, { signal })
					);
				}
			} catch (error) {
				signal.throwIfAborted();
				stop.abort(error);
				throw error;
			}
			count.round = Math.max(count.round, Number(account.round));
			if (account.status !== 'Online') continue;
			count.online++;
			if (account.incentiveEligible === true) count.eligible++;
			const amount = BigInt(account.amount);
			onlineStake += amount;
			if (amount >= min && amount <= max) count.inBand++;
			if (blockRewardStatus(account, { contract: null }).registered) {
				count.eligibleInBand++;
				eligibleStake += amount;
				count.eligibleAddresses.push(address);
			}
		}
	}
	await Promise.all(Array.from({ length: Math.min(12, addresses.length) }, () => worker()));
	signal.throwIfAborted();
	count.onlineStake = Number(onlineStake);
	count.eligibleStake = Number(eligibleStake);
	count.eligibleAddresses.sort();
	count.asOf = new Date().toISOString();
	return count;
}
