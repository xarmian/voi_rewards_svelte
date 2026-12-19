import { expect, test, vi } from 'vitest';
import { reroute } from './hooks';
import { GET } from './routes/api/proposers/+server';

vi.mock('$lib/mimir', () => ({ mimirClient: { rpc: vi.fn() } }));

test('reroutes the legacy wallet details URL to the proposers handler', async () => {
	const url = new URL(
		'https://api.voirewards.com/proposers/index_main_3.php?action=walletDetails&wallet=X'
	);
	expect(await reroute({ url, fetch: vi.fn() })).toBe('/api/proposers');
	expect(url.search).toBe('?action=walletDetails&wallet=X');
});

test('reroutes a trailing slash on the legacy API host to the gone path', async () => {
	const url = new URL('https://api.voirewards.com/calculator/');
	expect(await reroute({ url, fetch: vi.fn() })).toBe('/__legacy-api-gone');
});

test('leaves the main site home page unchanged', async () => {
	const url = new URL('https://voirewards.com/');
	expect(await reroute({ url, fetch: vi.fn() })).toBeUndefined();
});

test('the proposers handler reads the action from the original legacy URL', async () => {
	const url = new URL('https://api.voirewards.com/proposers/index_main_3.php?action=epoch-detail');
	expect(await reroute({ url, fetch: vi.fn() })).toBe('/api/proposers');
	const request = new Request(url, { signal: new AbortController().signal });
	const response = await GET({ url, request } as Parameters<typeof GET>[0]);
	expect(response.status).toBe(410);
	expect(await response.json()).toEqual({ error: 'This action is no longer available' });
});
