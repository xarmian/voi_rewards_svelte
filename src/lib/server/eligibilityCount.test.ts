import { describe, expect, it, vi } from 'vitest';
import {
	BLOCK_REWARD_MAX_MICROVOI,
	BLOCK_REWARD_MIN_MICROVOI
} from '$lib/rewards/blockRewardConstants';
import { countEligibility } from './eligibilityCount';

const MIN = BigInt(BLOCK_REWARD_MIN_MICROVOI);
const MAX = BigInt(BLOCK_REWARD_MAX_MICROVOI);
const online = { status: 'Online', amount: MIN, round: 10n, incentiveEligible: true };

function indexerPages(pages: { accounts: { address: string }[]; nextToken?: string }[]) {
	const query = {
		onlineOnly: vi.fn().mockReturnThis(),
		exclude: vi.fn().mockReturnThis(),
		limit: vi.fn().mockReturnThis(),
		nextToken: vi.fn().mockReturnThis(),
		do: vi.fn()
	};
	for (const page of pages) query.do.mockResolvedValueOnce(page);
	return { searchAccounts: vi.fn(() => query), query };
}

function addresses(count: number, offset = 0) {
	return Array.from({ length: count }, (_, i) => ({ address: `account-${i + offset}` }));
}

function algodReads(read = vi.fn().mockResolvedValue(online)) {
	const exclude = vi.fn((value: string) => {
		expect(value).toBe('all');
	});
	return {
		accountInformation: vi.fn((address: string) => ({
			exclude: (value: string) => {
				exclude(value);
				return { do: () => read(address) };
			}
		})),
		read
	};
}

describe('countEligibility', () => {
	it('walks a full page and a short second page, using the returned token', async () => {
		const indexer = indexerPages([
			{ accounts: addresses(1000), nextToken: 'second' },
			{ accounts: addresses(2, 1000), nextToken: 'unused' }
		]);
		const algod = algodReads();
		const started = Date.now();
		const count = await countEligibility({ indexer, algod });
		expect(count).toMatchObject({
			online: 1002,
			eligible: 1002,
			inBand: 1002,
			eligibleInBand: 1002,
			round: 10
		});
		expect(new Date(count.asOf).toISOString()).toBe(count.asOf);
		expect(Date.parse(count.asOf)).toBeGreaterThanOrEqual(started);
		expect(Date.parse(count.asOf)).toBeLessThanOrEqual(Date.now());
		expect(indexer.query.do).toHaveBeenCalledTimes(2);
		expect(indexer.query.nextToken).toHaveBeenCalledExactlyOnceWith('second');
		expect(indexer.query.onlineOnly).toHaveBeenCalledWith(true);
		expect(indexer.query.exclude).toHaveBeenCalledWith('all');
		expect(indexer.query.limit).toHaveBeenCalledWith(1000);
		expect(new Set(algod.read.mock.calls.map(([address]) => address)).size).toBe(1002);
	});

	it('stops after a full page without a next token', async () => {
		const indexer = indexerPages([{ accounts: addresses(1000) }]);
		expect((await countEligibility({ indexer, algod: algodReads() })).online).toBe(1000);
		expect(indexer.query.do).toHaveBeenCalledTimes(1);
	});

	it('counts only algod-online accounts, inclusive bounds, and explicit eligibility', async () => {
		const accounts = [
			online,
			{ ...online, amount: MAX },
			{ ...online, amount: MIN - 1n },
			{ ...online, amount: MAX + 1n },
			{ status: 'Online', amount: MIN, round: 20n },
			{ ...online, incentiveEligible: false },
			{ ...online, status: 'Offline', round: 99n },
			{ ...online, status: 'NotParticipating' }
		];
		const indexer = indexerPages([{ accounts: addresses(accounts.length) }]);
		const algod = algodReads(
			vi.fn(async (address: string) => accounts[Number(address.split('-')[1])])
		);
		expect(await countEligibility({ indexer, algod })).toMatchObject({
			online: 6,
			eligible: 4,
			inBand: 4,
			eligibleInBand: 2,
			round: 99
		});
	});

	it('retries a failed read once and counts its successful result', async () => {
		const algod = algodReads(
			vi.fn().mockRejectedValueOnce(new Error('temporary')).mockResolvedValueOnce(online)
		);
		const indexer = indexerPages([{ accounts: addresses(1) }]);
		expect((await countEligibility({ indexer, algod })).eligibleInBand).toBe(1);
		expect(algod.read.mock.calls).toEqual([['account-0'], ['account-0']]);
	});

	it('rejects the whole count when the retry also fails', async () => {
		const error = new Error('unavailable');
		const algod = algodReads(vi.fn().mockRejectedValue(error));
		const indexer = indexerPages([{ accounts: addresses(1) }]);
		await expect(countEligibility({ indexer, algod })).rejects.toBe(error);
		expect(algod.read).toHaveBeenCalledTimes(2);
	});

	it('never has more than 12 algod reads in flight, including retries', async () => {
		let active = 0;
		let peak = 0;
		const attempted = new Set<string>();
		const algod = algodReads(
			vi.fn(async (address: string) => {
				active++;
				peak = Math.max(peak, active);
				await new Promise<void>((resolve) => setTimeout(resolve, 0));
				active--;
				if (!attempted.has(address)) {
					attempted.add(address);
					throw new Error('retry');
				}
				return online;
			})
		);
		const indexer = indexerPages([{ accounts: addresses(37) }]);
		expect((await countEligibility({ indexer, algod })).online).toBe(37);
		expect(peak).toBeLessThanOrEqual(12);
		expect(active).toBe(0);
		expect(algod.read).toHaveBeenCalledTimes(74);
	});
});
