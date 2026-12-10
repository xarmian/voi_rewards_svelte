import { expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import HomeTop from './HomeTop.svelte';
import type { DashboardData } from '$lib/server/home';
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn() }));
function fixture(pending = false): DashboardData {
	return {
		page: 'dashboard',
		chrome: 'hero',
		markets: Promise.resolve({
			state: 'ready',
			value: { rows: [], volume24h: null, liquidity: null, asOf: '2026-10-25T02:38:45Z' }
		}),
		onlineStake: pending
			? new Promise(() => {})
			: Promise.resolve({
					state: 'ready',
					value: [{ date: '2026-10-25', stake: 725200000 }]
				}),
		price: pending
			? new Promise(() => {})
			: Promise.resolve({
					state: 'ready',
					value: { price: 0.000127, change24h: -1.01, mcap: 265986 }
				}),
		onlineCount: pending ? new Promise(() => {}) : Promise.resolve({ state: 'ready', value: 152 })
	};
}
it.each([false, true])(
	'SSR renders the real-time APR, three tiles and pending stream placeholders (pending=%s)',
	(pending) => {
		const { body } = render(HomeTop, { props: { data: fixture(pending) } });
		expect(body.match(/<h1\b/g)).toHaveLength(1);
		expect(body).toContain('Real-time APR');
		const tiles = [...body.matchAll(/<div class="grid min-w-0 ([^"]+)"/g)].map(
			([, classes]) => classes
		);
		expect(tiles).toEqual([
			'md:col-span-1 lg:col-span-3',
			'md:col-span-1 lg:col-span-3',
			'md:col-span-1 lg:col-span-3'
		]);
		expect(body).toContain('Online stake');
		expect(body).toContain('Online accounts');
		expect(body).toContain('VOI price');
		expect(body).toContain('aria-busy="true"');
		expect(body).not.toContain('$0');
		expect(body).toContain('role="search"');
		expect(body).not.toContain('>Try<');
		expect(body).not.toMatch(/epoch/i);
	}
);
