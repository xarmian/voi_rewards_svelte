import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const countEligibility = vi.hoisted(() => vi.fn());
vi.mock('$lib/server/eligibilityCount', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/eligibilityCount')>()),
	countEligibility
}));

const count = {
	asOf: '2026-11-28T12:00:00.000Z',
	round: 24000000,
	online: 166,
	eligible: 68,
	inBand: 128,
	eligibleInBand: 63,
	onlineStake: 507_200_000_000_000,
	eligibleStake: 305_400_000_000_000,
	eligibleAddresses: ['A', 'B']
};

async function load() {
	vi.resetModules();
	return (await import('./+server')).GET;
}

describe('/api/eligibility-count', () => {
	beforeEach(() => countEligibility.mockReset());
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('returns the count with the public cache policy', async () => {
		countEligibility.mockResolvedValue(count);
		const GET = await load();
		const response = await GET({} as never);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual(count);
		expect(response.headers.get('Cache-Control')).toBe(
			'public, max-age=0, s-maxage=600, stale-while-revalidate=600'
		);
	});

	it('reuses the completed count for ten minutes then refreshes', async () => {
		vi.useFakeTimers();
		countEligibility.mockResolvedValue(count);
		const GET = await load();
		await GET({} as never);
		vi.advanceTimersByTime(10 * 60 * 1000 - 1);
		await GET({} as never);
		expect(countEligibility).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(1);
		const refreshed = { ...count, eligibleInBand: 64 };
		countEligibility.mockResolvedValue(refreshed);
		expect(await (await GET({} as never)).json()).toEqual(refreshed);
		expect(countEligibility).toHaveBeenCalledTimes(2);
	});

	it('shares an in-flight count across concurrent requests', async () => {
		let finish!: (value: typeof count) => void;
		countEligibility.mockReturnValue(
			new Promise((resolve) => {
				finish = resolve;
			})
		);
		const GET = await load();
		const requests = [GET({} as never), GET({} as never)];
		expect(countEligibility).toHaveBeenCalledTimes(1);
		finish(count);
		for (const response of await Promise.all(requests))
			expect(await response.json()).toEqual(count);
	});

	it('logs failure, returns 502 with no-store, and allows the next request to retry', async () => {
		const error = new Error('algod unavailable');
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		countEligibility.mockRejectedValueOnce(error).mockResolvedValueOnce(count);
		const GET = await load();
		const response = await GET({} as never);
		expect(response.status).toBe(502);
		expect(await response.json()).toEqual({ error: 'Eligibility count unavailable' });
		expect(response.headers.get('Cache-Control')).toBe('no-store');
		expect(log).toHaveBeenCalledWith(expect.any(String), error);
		expect((await GET({} as never)).status).toBe(200);
		expect(countEligibility).toHaveBeenCalledTimes(2);
	});

	it('serves the previous count with public cache headers when an expired refresh fails', async () => {
		vi.useFakeTimers();
		const error = new Error('refresh unavailable');
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		countEligibility
			.mockResolvedValueOnce(count)
			.mockRejectedValueOnce(error)
			.mockResolvedValueOnce(count);
		const GET = await load();
		await GET({} as never);
		await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
		const response = await GET({} as never);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual(count);
		expect(response.headers.get('Cache-Control')).toBe(
			'public, max-age=0, s-maxage=600, stale-while-revalidate=600'
		);
		expect(log).toHaveBeenCalledWith(expect.any(String), error);
		await GET({} as never);
		expect(countEligibility).toHaveBeenCalledTimes(3);
	});

	it('stops serving the previous count an hour after it was read, and recovers', async () => {
		vi.useFakeTimers();
		vi.spyOn(console, 'error').mockImplementation(() => {});
		countEligibility
			.mockResolvedValueOnce(count)
			.mockRejectedValueOnce(new Error('refresh unavailable'))
			.mockRejectedValueOnce(new Error('refresh unavailable'))
			.mockResolvedValueOnce(count);
		const GET = await load();
		await GET({} as never);
		await vi.advanceTimersByTimeAsync(60 * 60 * 1000 - 1);
		expect((await GET({} as never)).status).toBe(200);
		await vi.advanceTimersByTimeAsync(1);
		const response = await GET({} as never);
		expect(response.status).toBe(502);
		expect(await response.json()).toEqual({ error: 'Eligibility count unavailable' });
		expect(response.headers.get('Cache-Control')).toBe('no-store');
		expect((await GET({} as never)).status).toBe(200);
		expect(countEligibility).toHaveBeenCalledTimes(4);
	});

	it('aborts a stalled count after 20 seconds, releases pending, and allows another request', async () => {
		vi.useFakeTimers();
		vi.spyOn(console, 'error').mockImplementation(() => {});
		countEligibility
			.mockImplementationOnce(() => new Promise(() => {}))
			.mockResolvedValueOnce(count);
		const GET = await load();
		const completed = vi.fn();
		const pending = Promise.resolve(GET({} as never)).then(completed);
		await vi.advanceTimersByTimeAsync(19_999);
		expect(completed).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(completed).toHaveBeenCalledTimes(1);
		await pending;
		const response = completed.mock.calls[0][0] as Response;
		expect(response.status).toBe(502);
		expect(response.headers.get('Cache-Control')).toBe('no-store');
		expect(countEligibility.mock.calls[0][0].signal.aborted).toBe(true);
		expect((await GET({} as never)).status).toBe(200);
		expect(countEligibility).toHaveBeenCalledTimes(2);
		expect(vi.getTimerCount()).toBe(0);
	});
});
