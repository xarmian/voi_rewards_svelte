import { modelsv2 } from 'algosdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	BLOCK_REWARD_MAX_MICROVOI,
	BLOCK_REWARD_MIN_MICROVOI
} from '$lib/rewards/blockRewardConstants';
import { countEligibility } from './eligibilityCount';
import { UPSTREAM_TIMEOUT_MS } from './fetchWithTimeout';

const MIN = BigInt(BLOCK_REWARD_MIN_MICROVOI);
const MAX = BigInt(BLOCK_REWARD_MAX_MICROVOI);
const online = {
	status: 'Online',
	amount: MIN,
	round: 10n,
	incentiveEligible: true,
	participation: new modelsv2.AccountParticipation({
		selectionParticipationKey: new Uint8Array(32),
		voteFirstValid: 1n,
		voteKeyDilution: 10n,
		voteLastValid: 100n,
		voteParticipationKey: new Uint8Array(32)
	})
};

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
	const request = vi
		.fn<
			(
				address: string,
				headers?: Record<string, string>,
				options?: { signal?: AbortSignal }
			) => Promise<typeof online>
		>()
		.mockImplementation((address) => read(address));
	const exclude = vi.fn((value: string) => {
		expect(value).toBe('all');
	});
	return {
		accountInformation: vi.fn((address: string) => ({
			exclude: (value: string) => {
				exclude(value);
				return {
					do: (headers?: Record<string, string>, options?: { signal?: AbortSignal }) =>
						request(address, headers, options)
				};
			}
		})),
		read,
		request
	};
}

describe('countEligibility', () => {
	afterEach(() => vi.useRealTimers());

	it('continues after a short page with a token and stops on an empty page with a token', async () => {
		const indexer = indexerPages([
			{ accounts: addresses(2), nextToken: 'second' },
			{ accounts: [], nextToken: 'unused' }
		]);
		const algod = algodReads();
		const started = Date.now();
		const count = await countEligibility({ indexer, algod });
		expect(count).toMatchObject({
			online: 2,
			eligible: 2,
			inBand: 2,
			eligibleInBand: 2,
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
		expect(new Set(algod.read.mock.calls.map(([address]) => address)).size).toBe(2);
	});

	it('stops after a full page without a next token', async () => {
		const indexer = indexerPages([{ accounts: addresses(1000) }]);
		expect((await countEligibility({ indexer, algod: algodReads() })).online).toBe(1000);
		expect(indexer.query.do).toHaveBeenCalledTimes(1);
	});

	it('reads and counts every account from two non-empty pages', async () => {
		const first = addresses(2);
		const second = addresses(3, 2);
		const indexer = indexerPages([{ accounts: first, nextToken: 'second' }, { accounts: second }]);
		const algod = algodReads();
		expect((await countEligibility({ indexer, algod })).online).toBe(5);
		expect(algod.read.mock.calls).toEqual([...first, ...second].map(({ address }) => [address]));
		expect(indexer.query.do).toHaveBeenCalledTimes(2);
		expect(indexer.query.nextToken).toHaveBeenCalledExactlyOnceWith('second');
		expect(indexer.query.nextToken.mock.invocationCallOrder[0]).toBeGreaterThan(
			indexer.query.do.mock.invocationCallOrder[0]
		);
		expect(indexer.query.nextToken.mock.invocationCallOrder[0]).toBeLessThan(
			indexer.query.do.mock.invocationCallOrder[1]
		);
	});

	it('passes signals to successful reads without aborting them after settlement', async () => {
		vi.useFakeTimers();
		const indexer = indexerPages([{ accounts: addresses(1) }]);
		const algod = algodReads();
		await countEligibility({ indexer, algod });
		await vi.advanceTimersByTimeAsync(UPSTREAM_TIMEOUT_MS);
		expect(indexer.query.do).toHaveBeenCalledExactlyOnceWith(undefined, {
			signal: expect.any(AbortSignal)
		});
		expect(algod.request).toHaveBeenCalledExactlyOnceWith('account-0', undefined, {
			signal: expect.any(AbortSignal)
		});
		expect(indexer.query.do.mock.calls[0][1].signal.aborted).toBe(false);
		expect(algod.request.mock.calls[0][2]?.signal?.aborted).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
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

	it('sums stake and lists, in order, only accounts that pass every reward rule', async () => {
		const accounts: Record<string, unknown> = {
			delta: online,
			alpha: { ...online, amount: MAX },
			charlie: { ...online, round: 100n },
			expired: { ...online, round: 101n },
			keyless: { ...online, participation: undefined },
			below: { ...online, amount: MIN - 1n },
			above: { ...online, amount: MAX + 1n },
			unregistered: { ...online, incentiveEligible: false },
			offline: { ...online, status: 'Offline' }
		};
		const indexer = indexerPages([
			{ accounts: Object.keys(accounts).map((address) => ({ address })) }
		]);
		const algod = algodReads(vi.fn(async (address: string) => accounts[address]));
		expect(await countEligibility({ indexer, algod })).toMatchObject({
			online: 8,
			eligible: 7,
			inBand: 6,
			eligibleInBand: 3,
			onlineStake: Number(MIN * 6n + MAX * 2n),
			eligibleStake: Number(MIN * 2n + MAX),
			eligibleAddresses: ['alpha', 'charlie', 'delta']
		});
	});

	it('adds stake exactly before converting it', async () => {
		const large = { ...online, amount: BigInt(Number.MAX_SAFE_INTEGER) };
		const indexer = indexerPages([{ accounts: addresses(4) }]);
		const algod = algodReads(
			vi.fn(async (address: string) => (address === 'account-0' ? large : { ...large, amount: 1n }))
		);
		const count = await countEligibility({ indexer, algod });
		expect(count.onlineStake).toBe(Number(BigInt(Number.MAX_SAFE_INTEGER) + 3n));
		expect(count.eligibleStake).toBe(0);
		expect(count.eligibleAddresses).toEqual([]);
	});

	it('waits 500 ms before retrying a failed read and counts its successful result', async () => {
		vi.useFakeTimers();
		const algod = algodReads(
			vi.fn().mockRejectedValueOnce(new Error('temporary')).mockResolvedValueOnce(online)
		);
		const indexer = indexerPages([{ accounts: addresses(1) }]);
		const pending = countEligibility({ indexer, algod });
		await vi.advanceTimersByTimeAsync(499);
		expect(algod.read).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect((await pending).eligibleInBand).toBe(1);
		expect(vi.getTimerCount()).toBe(0);
		expect(algod.read.mock.calls).toEqual([['account-0'], ['account-0']]);
	});

	it('rejects the whole count when the retry also fails', async () => {
		vi.useFakeTimers();
		const error = new Error('unavailable');
		const algod = algodReads(vi.fn().mockRejectedValue(error));
		const indexer = indexerPages([{ accounts: addresses(1) }]);
		const rejected = expect(countEligibility({ indexer, algod })).rejects.toBe(error);
		await vi.advanceTimersByTimeAsync(500);
		await rejected;
		expect(algod.read).toHaveBeenCalledTimes(2);
	});

	it('never has more than 12 algod reads in flight, including retries', async () => {
		vi.useFakeTimers();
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
		const pending = countEligibility({ indexer, algod });
		await vi.runAllTimersAsync();
		expect((await pending).online).toBe(37);
		expect(peak).toBeLessThanOrEqual(12);
		expect(active).toBe(0);
		expect(algod.read).toHaveBeenCalledTimes(74);
	});

	it('stops taking addresses after a retry fails, even when in-flight reads finish later', async () => {
		vi.useFakeTimers();
		const error = new Error('unavailable');
		const finish: (() => void)[] = [];
		const algod = algodReads(
			vi.fn((address: string) => {
				if (address === 'account-0') return Promise.reject(error);
				return new Promise<typeof online>((resolve) => finish.push(() => resolve(online)));
			})
		);
		const indexer = indexerPages([{ accounts: addresses(100) }]);
		const rejected = expect(countEligibility({ indexer, algod })).rejects.toBe(error);
		await vi.advanceTimersByTimeAsync(500);
		await rejected;
		expect(algod.read).toHaveBeenCalledTimes(13);
		const inFlight = algod.request.mock.calls.filter(([address]) => address !== 'account-0');
		expect(inFlight).toHaveLength(11);
		for (const [, , options] of inFlight) {
			expect(options?.signal?.aborted).toBe(true);
			expect(options?.signal?.reason).toBe(error);
		}
		for (const resolve of finish) resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(algod.read).toHaveBeenCalledTimes(13);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('times out a stalled algod read and retries it after 500 ms', async () => {
		vi.useFakeTimers();
		const algod = algodReads(
			vi
				.fn()
				.mockImplementationOnce(() => new Promise(() => {}))
				.mockResolvedValueOnce(online)
		);
		const indexer = indexerPages([{ accounts: addresses(1) }]);
		const pending = countEligibility({ indexer, algod });
		await vi.advanceTimersByTimeAsync(UPSTREAM_TIMEOUT_MS + 499);
		expect(algod.read).toHaveBeenCalledTimes(1);
		expect(algod.request.mock.calls[0][2]?.signal?.aborted).toBe(true);
		expect(algod.request.mock.calls[0][2]?.signal?.reason.name).toBe('TimeoutError');
		await vi.advanceTimersByTimeAsync(1);
		expect(algod.read).toHaveBeenCalledTimes(2);
		expect((await pending).online).toBe(1);
		expect(algod.request.mock.calls[1][2]?.signal?.aborted).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('rejects when both attempts stall without starting more addresses', async () => {
		vi.useFakeTimers();
		const algod = algodReads(vi.fn(() => new Promise(() => {})));
		const indexer = indexerPages([{ accounts: addresses(100) }]);
		const failed = vi.fn();
		void countEligibility({ indexer, algod }).catch(failed);
		await vi.advanceTimersByTimeAsync(2 * UPSTREAM_TIMEOUT_MS + 500);
		expect(failed).toHaveBeenCalledWith(expect.objectContaining({ name: 'TimeoutError' }));
		expect(algod.read).toHaveBeenCalledTimes(24);
		for (const [, , options] of algod.request.mock.calls) {
			expect(options?.signal?.aborted).toBe(true);
		}
		expect(vi.getTimerCount()).toBe(0);
	});

	it('bounds every indexer page, including a stalled continuation', async () => {
		vi.useFakeTimers();
		const indexer = indexerPages([{ accounts: addresses(1000), nextToken: 'second' }]);
		indexer.query.do.mockImplementationOnce(() => new Promise(() => {}));
		const algod = algodReads();
		const failed = vi.fn();
		void countEligibility({ indexer, algod }).catch(failed);
		await vi.advanceTimersByTimeAsync(UPSTREAM_TIMEOUT_MS);
		expect(indexer.query.do).toHaveBeenCalledTimes(2);
		expect(failed).toHaveBeenCalledWith(expect.objectContaining({ name: 'TimeoutError' }));
		expect(indexer.query.do.mock.calls[1][1]?.signal?.aborted).toBe(true);
		expect(indexer.query.do.mock.calls[1][1]?.signal?.reason.name).toBe('TimeoutError');
		expect(algod.read).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('rejects on abort and starts no more reads when in-flight reads settle', async () => {
		vi.useFakeTimers();
		const controller = new AbortController();
		const finish: (() => void)[] = [];
		const algod = algodReads(
			vi.fn(
				() =>
					new Promise<typeof online>((resolve) => {
						finish.push(() => resolve(online));
					})
			)
		);
		const indexer = indexerPages([{ accounts: addresses(100) }]);
		const failed = vi.fn();
		void countEligibility({ indexer, algod, signal: controller.signal }).catch(failed);
		await vi.advanceTimersByTimeAsync(0);
		expect(algod.read).toHaveBeenCalledTimes(12);
		controller.abort();
		await vi.advanceTimersByTimeAsync(0);
		expect(failed).toHaveBeenCalledWith(controller.signal.reason);
		expect(algod.request).toHaveBeenCalledTimes(12);
		for (const [, , options] of algod.request.mock.calls) {
			expect(options?.signal?.aborted).toBe(true);
			expect(options?.signal?.reason).toBe(controller.signal.reason);
		}
		for (const resolve of finish) resolve();
		await vi.advanceTimersByTimeAsync(2 * UPSTREAM_TIMEOUT_MS + 500);
		expect(algod.read).toHaveBeenCalledTimes(12);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('cancels a stalled indexer page when the caller aborts', async () => {
		vi.useFakeTimers();
		const controller = new AbortController();
		const indexer = indexerPages([]);
		indexer.query.do.mockReturnValue(new Promise(() => {}));
		const failed = vi.fn();
		void countEligibility({ indexer, algod: algodReads(), signal: controller.signal }).catch(
			failed
		);
		await vi.advanceTimersByTimeAsync(0);
		controller.abort();
		await vi.advanceTimersByTimeAsync(0);
		expect(failed).toHaveBeenCalledWith(controller.signal.reason);
		expect(indexer.query.do.mock.calls[0][1]?.signal?.aborted).toBe(true);
		expect(indexer.query.do.mock.calls[0][1]?.signal?.reason).toBe(controller.signal.reason);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('does not retry if aborted during the retry delay', async () => {
		vi.useFakeTimers();
		const controller = new AbortController();
		const algod = algodReads(vi.fn().mockRejectedValue(new Error('rate limited')));
		const indexer = indexerPages([{ accounts: addresses(1) }]);
		const failed = vi.fn();
		void countEligibility({ indexer, algod, signal: controller.signal }).catch(failed);
		await vi.advanceTimersByTimeAsync(499);
		controller.abort();
		await vi.advanceTimersByTimeAsync(1);
		expect(failed).toHaveBeenCalledWith(controller.signal.reason);
		expect(algod.read).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});
});
