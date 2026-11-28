import type { modelsv2 } from 'algosdk';
import {
	BLOCK_REWARD_MAX_MICROVOI,
	BLOCK_REWARD_MIN_MICROVOI
} from '$lib/rewards/blockRewardConstants';
import { algodClient, algodIndexer } from '$lib/utils/algod';

export type EligibilityCount = {
	asOf: string;
	round: number;
	online: number;
	eligible: number;
	inBand: number;
	eligibleInBand: number;
};

type Account = Pick<modelsv2.Account, 'amount' | 'round' | 'status' | 'incentiveEligible'>;
type AccountSearch = {
	onlineOnly(value: boolean): AccountSearch;
	exclude(value: string): AccountSearch;
	limit(value: number): AccountSearch;
	nextToken(value: string): AccountSearch;
	do(): Promise<{ accounts: { address: string }[]; nextToken?: string }>;
};
type Dependencies = {
	indexer?: { searchAccounts(): AccountSearch };
	algod?: {
		accountInformation(address: string): { exclude(value: string): { do(): Promise<Account> } };
	};
};

export async function countEligibility({
	indexer = algodIndexer,
	algod = algodClient
}: Dependencies = {}): Promise<EligibilityCount> {
	const addresses: string[] = [];
	let nextToken: string | undefined;
	do {
		const query = indexer.searchAccounts().onlineOnly(true).exclude('all').limit(1000);
		if (nextToken) query.nextToken(nextToken);
		const page = await query.do();
		addresses.push(...page.accounts.map(({ address }) => address));
		nextToken = page.nextToken;
		if (page.accounts.length < 1000) break;
	} while (nextToken);

	const count: EligibilityCount = {
		asOf: '',
		round: 0,
		online: 0,
		eligible: 0,
		inBand: 0,
		eligibleInBand: 0
	};
	const min = BigInt(BLOCK_REWARD_MIN_MICROVOI);
	const max = BigInt(BLOCK_REWARD_MAX_MICROVOI);
	let cursor = 0;
	async function worker() {
		while (cursor < addresses.length) {
			const address = addresses[cursor++];
			let account: Account;
			try {
				account = await algod.accountInformation(address).exclude('all').do();
			} catch {
				account = await algod.accountInformation(address).exclude('all').do();
			}
			count.round = Math.max(count.round, Number(account.round));
			if (account.status !== 'Online') continue;
			count.online++;
			const eligible = account.incentiveEligible === true;
			if (eligible) count.eligible++;
			const amount = BigInt(account.amount);
			if (amount >= min && amount <= max) {
				count.inBand++;
				if (eligible) count.eligibleInBand++;
			}
		}
	}
	await Promise.all(Array.from({ length: Math.min(12, addresses.length) }, () => worker()));
	count.asOf = new Date().toISOString();
	return count;
}
