import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('$lib/config', () => ({ config: { proposalApiBaseUrl: 'https://test.invalid' } }));

const URL = 'https://test.invalid?action=blacklist-balance';
let getBlacklistBalance: () => Promise<number>;

beforeEach(async () => {
	vi.resetModules();
	vi.useFakeTimers();
	vi.setSystemTime(1000);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ blacklist_balance_total: '50' }))
	);
	({ getBlacklistBalance } = await import('./blacklist'));
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it('reads the blacklist balance in micro-VOI, shared and cached for five minutes', async () => {
	expect(await Promise.all([getBlacklistBalance(), getBlacklistBalance()])).toEqual([50, 50]);
	expect(fetch).toHaveBeenCalledExactlyOnceWith(URL);
	vi.setSystemTime(1000 + 5 * 60_000 - 1);
	expect(await getBlacklistBalance()).toBe(50);
	expect(fetch).toHaveBeenCalledTimes(1);
	vi.setSystemTime(1000 + 5 * 60_000);
	vi.mocked(fetch).mockResolvedValueOnce(Response.json({ blacklist_balance_total: 70 }));
	expect(await getBlacklistBalance()).toBe(70);
	expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([
	['HTTP 500', () => new Response(null, { status: 500 })],
	['a negative value', () => Response.json({ blacklist_balance_total: '-1' })],
	['a non-finite value', () => Response.json({ blacklist_balance_total: 'x' })],
	['a missing value', () => Response.json({})],
	['a null value', () => Response.json({ blacklist_balance_total: null })],
	['an empty string', () => Response.json({ blacklist_balance_total: '' })],
	['a whitespace string', () => Response.json({ blacklist_balance_total: ' ' })],
	['a boolean', () => Response.json({ blacklist_balance_total: false })]
])('rejects on %s and does not cache it', async (_, response) => {
	vi.mocked(fetch).mockImplementationOnce(async () => response());
	await expect(getBlacklistBalance()).rejects.toThrow();
	expect(await getBlacklistBalance()).toBe(50);
	expect(fetch).toHaveBeenCalledTimes(2);
});
