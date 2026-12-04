import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc, live } = vi.hoisted(() => ({ rpc: vi.fn(), live: vi.fn() }));
vi.mock('$lib/mimir', () => ({ mimirClient: {} }));
vi.mock('$lib/server/markets/humblePrice', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/markets/humblePrice')>()),
	fetchHumbleVoiUsd: live
}));
vi.mock('$lib/server/supabase', () => ({
	supabasePrivateClient: {
		rpc: (...args: unknown[]) => ({ abortSignal: () => rpc(...args) })
	}
}));

// The handler caches the price at module level, so each test loads a fresh module.
async function load() {
	vi.resetModules();
	return (await import('./+server')).GET;
}

describe('/api/voi-price', () => {
	beforeEach(() => {
		rpc.mockReset();
		live.mockReset().mockResolvedValue(null);
	});
	afterEach(() => vi.useRealTimers());

	it('uses the newest bucket that has a price when the last one is null', async () => {
		rpc.mockResolvedValue({
			data: [
				{ bucket_time: '100', value: 0.002 },
				{ bucket_time: '200', value: 0.003 },
				{ bucket_time: '300', value: null }
			],
			error: null
		});
		const GET = await load();
		const body = await (await GET({} as never)).json();
		expect(body.price).toBe(0.003);
	});

	it('uses the last bucket when it has a price', async () => {
		rpc.mockResolvedValue({
			data: [
				{ bucket_time: '100', value: 0.002 },
				{ bucket_time: '200', value: 0.004 }
			],
			error: null
		});
		const GET = await load();
		expect((await (await GET({} as never)).json()).price).toBe(0.004);
	});
});

it('replaces aVOI-level history with live Humble and preserves its source in cache', async () => {
	rpc.mockResolvedValue({ data: [{ value: 1.2e-7 }], error: null });
	live.mockResolvedValue({ price: 7.15e-5, asOf: '2026-12-04T12:00:00Z' });
	const GET = await load();
	for (let i = 0; i < 2; i++) {
		expect(await (await GET({} as never)).json()).toMatchObject({
			price: 7.15e-5,
			source: 'humble-live'
		});
	}
});

it.each(['error', 'throw', 'zero', 'null', 'empty'])(
	'keeps a good cached price stale when both sources fail: %s',
	async (failure) => {
		vi.useFakeTimers();
		try {
			rpc.mockResolvedValue({ data: [{ value: 7e-5 }], error: null });
			live.mockResolvedValue(null);
			const GET = await load();
			expect((await (await GET({} as never)).json()).price).toBe(7e-5);
			await vi.advanceTimersByTimeAsync(300_001);
			if (failure === 'throw') rpc.mockRejectedValue(new Error('unavailable'));
			else
				rpc.mockResolvedValue({
					data: failure === 'empty' ? [] : [{ value: failure === 'zero' ? 0 : null }],
					error: failure === 'error' ? new Error('unavailable') : null
				});
			const response = await GET({} as never);
			expect(await response.json()).toMatchObject({
				price: 7e-5,
				source: 'history',
				isStale: true
			});
			expect(response.headers.has('Cache-Control')).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	}
);

it('uses live Humble when history throws', async () => {
	rpc.mockRejectedValue(new Error('unavailable'));
	live.mockResolvedValue({ price: 7.15e-5, asOf: null });
	const GET = await load();
	expect(await (await GET({} as never)).json()).toMatchObject({
		price: 7.15e-5,
		source: 'humble-live'
	});
});

it('returns the uncached error response when neither source has a price', async () => {
	rpc.mockResolvedValue({ data: [{ value: 0 }], error: null });
	live.mockResolvedValue(null);
	const GET = await load();
	const response = await GET({} as never);
	expect(await response.json()).toMatchObject({
		price: 0,
		source: 'none',
		error: 'Failed to fetch price'
	});
	expect(response.headers.has('Cache-Control')).toBe(false);
});

it('prefers live Humble reserves over a close but older history price', async () => {
	rpc.mockResolvedValue({ data: [{ value: 7e-5 }], error: null });
	live.mockResolvedValue({ price: 7.15e-5, asOf: '2026-12-04T12:00:00Z' });
	const GET = await load();
	expect(await (await GET({} as never)).json()).toMatchObject({
		price: 7.15e-5,
		source: 'humble-live'
	});
});
