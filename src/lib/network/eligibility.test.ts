import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const body = {
	asOf: '2026-12-10T12:00:00.000Z',
	round: 24_000_000,
	online: 169,
	eligible: 98,
	inBand: 131,
	eligibleInBand: 96,
	onlineStake: 507_200_000_000_000,
	eligibleStake: 305_400_000_000_000,
	eligibleAddresses: ['A', 'B']
};
const fetcher = vi.fn<typeof fetch>();
const without = (key: keyof typeof body) =>
	Object.fromEntries(Object.entries(body).filter(([name]) => name !== key));

async function load() {
	vi.resetModules();
	return (await import('./eligibility')).loadEligibility;
}

beforeEach(() => {
	fetcher.mockReset();
	fetcher.mockImplementation(async () => Response.json(body));
	vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('loadEligibility', () => {
	it('returns the checked figures with the addresses as a set', async () => {
		const loadEligibility = await load();
		expect(await loadEligibility()).toEqual({
			asOf: body.asOf,
			inBand: 131,
			eligibleInBand: 96,
			onlineStake: 507_200_000_000_000,
			eligibleStake: 305_400_000_000_000,
			eligibleAddresses: new Set(['A', 'B'])
		});
		expect(fetcher).toHaveBeenCalledExactlyOnceWith('/api/eligibility-count');
	});

	it('accepts a network with no eligible account', async () => {
		fetcher.mockResolvedValue(
			Response.json({ ...body, eligibleInBand: 0, eligibleStake: 0, eligibleAddresses: [] })
		);
		const loadEligibility = await load();
		expect((await loadEligibility()).eligibleAddresses.size).toBe(0);
	});

	it.each<[string, unknown]>([
		['a null body', null],
		['a missing time', without('asOf')],
		['an unreadable time', { ...body, asOf: 'soon' }],
		['a missing inBand', without('inBand')],
		['a missing eligibleInBand', without('eligibleInBand')],
		['a missing onlineStake', without('onlineStake')],
		['a missing eligibleStake', without('eligibleStake')],
		['a null number', { ...body, onlineStake: null }],
		['a numeric string', { ...body, eligibleStake: '1' }],
		['more eligible than online stake', { ...body, eligibleStake: body.onlineStake + 1 }],
		['a missing address list', without('eligibleAddresses')],
		['an address list that is not an array', { ...body, eligibleAddresses: 'AB' }],
		['an address that is not a string', { ...body, eligibleAddresses: ['A', 7] }]
	])('rejects %s', async (_, value) => {
		fetcher.mockResolvedValue(Response.json(value));
		const loadEligibility = await load();
		await expect(loadEligibility()).rejects.toThrow('Reward eligibility is unavailable');
	});

	it('rejects a number too large to be finite', async () => {
		fetcher.mockResolvedValue(
			new Response(JSON.stringify(body).replace('507200000000000', '1e999'))
		);
		const loadEligibility = await load();
		await expect(loadEligibility()).rejects.toThrow('Reward eligibility is unavailable');
	});

	it('rejects a failed response even when its body looks right', async () => {
		fetcher.mockResolvedValue(Response.json(body, { status: 502 }));
		const loadEligibility = await load();
		await expect(loadEligibility()).rejects.toThrow('Reward eligibility is unavailable');
	});

	it('shares one request between callers, before and after it settles', async () => {
		const loadEligibility = await load();
		const [first, second] = await Promise.all([loadEligibility(), loadEligibility()]);
		expect(second).toBe(first);
		expect(await loadEligibility()).toBe(first);
		expect(fetcher).toHaveBeenCalledTimes(1);
	});

	it('reads again after ten minutes, so a later page does not show old labels', async () => {
		vi.useFakeTimers();
		const loadEligibility = await load();
		await loadEligibility();
		vi.advanceTimersByTime(10 * 60 * 1000 - 1);
		await loadEligibility();
		expect(fetcher).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(1);
		await loadEligibility();
		expect(fetcher).toHaveBeenCalledTimes(2);
	});

	it('drops a failure so the next caller retries', async () => {
		fetcher.mockRejectedValueOnce(new Error('offline'));
		const loadEligibility = await load();
		await expect(loadEligibility()).rejects.toThrow('offline');
		expect((await loadEligibility()).inBand).toBe(131);
		expect(fetcher).toHaveBeenCalledTimes(2);
	});

	it('reads again when forced, and an older failure does not drop the newer read', async () => {
		let fail!: (cause: Error) => void;
		fetcher.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
		const loadEligibility = await load();
		const old = loadEligibility();
		const forced = loadEligibility(true);
		expect(fetcher).toHaveBeenCalledTimes(2);
		fail(new Error('late'));
		await expect(old).rejects.toThrow('late');
		expect(await loadEligibility()).toBe(await forced);
		expect(fetcher).toHaveBeenCalledTimes(2);
	});
});
