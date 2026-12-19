import type { Handle, RequestEvent } from '@sveltejs/kit';
import { createServerClient } from '@supabase/ssr';
import { beforeEach, expect, test, vi } from 'vitest';
import { handle } from './hooks.server';

vi.mock('$env/static/public', () => ({
	PUBLIC_SUPABASE_URL: 'https://example.invalid',
	PUBLIC_SUPABASE_ANON_KEY: 'test-key'
}));
vi.mock('@supabase/ssr', () => ({ createServerClient: vi.fn(() => ({})) }));

beforeEach(() => vi.clearAllMocks());

function request(href: string, method = 'GET') {
	const url = new URL(href);
	const event = {
		url,
		request: new Request(url, { method }),
		locals: {},
		cookies: { getAll: vi.fn(() => []), set: vi.fn() },
		setHeaders: vi.fn()
	} as unknown as RequestEvent;
	const resolved = new Response('resolved');
	const resolve = vi.fn<Parameters<Handle>[0]['resolve']>(async () => resolved);
	return { event, resolve, resolved };
}

for (const method of ['GET', 'POST']) {
	test.each([
		'/',
		'/v1/assets',
		'/voiwallet/x.apk',
		'/proposers/index.php',
		'/api/proposers?action=walletDetails',
		'/phase1'
	])(
		`${method} %s on the legacy API host returns 410 before redirects or client setup`,
		async (path) => {
			const { event, resolve } = request(`https://api.voirewards.com${path}`, method);
			const response = await handle({ event, resolve });
			expect(response.status).toBe(410);
			expect(await response.json()).toEqual({ error: 'This endpoint is no longer available' });
			expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
			expect(response.headers.get('Cache-Control')).toBe('no-store');
			expect(response.headers.get('Content-Type')).toContain('application/json');
			expect(resolve).not.toHaveBeenCalled();
			expect(createServerClient).not.toHaveBeenCalled();
		}
	);
}

test('returns the resolved response for the legacy proposers URL', async () => {
	const { event, resolve, resolved } = request(
		'https://api.voirewards.com/proposers/index_main_3.php?action=walletDetails&wallet=X'
	);
	const response = await handle({ event, resolve });
	expect(resolve).toHaveBeenCalledOnce();
	expect(response).toBe(resolved);
});

test.each([
	'https://voirewards.com/v1/assets',
	'https://voirewards.com/proposers/index_main_3.php'
])('%s resolves normally on the main site', async (href) => {
	const { event, resolve } = request(href);
	const response = await handle({ event, resolve });
	expect(response.status).not.toBe(410);
	expect(resolve).toHaveBeenCalledOnce();
});
