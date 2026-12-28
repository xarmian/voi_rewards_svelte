import { afterEach, expect, test, vi } from 'vitest';
import { fetchOutgoingApprovals } from './arc200';

vi.mock('./algod', () => ({ algodClient: {}, algodIndexer: {} }));
vi.mock('ulujs', () => ({ arc200: class {} }));

afterEach(() => {
	vi.unstubAllGlobals();
});

const live = {
	contractId: 7,
	owner: 'OWNER',
	spender: 'SPENDER',
	amount: '5',
	timestamp: 1,
	round: 1,
	transactionId: 'tx'
};

test('a non-OK response is a failure, not an empty list', async () => {
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('busy', { status: 503 })));
	await expect(fetchOutgoingApprovals('OWNER')).rejects.toThrow();
});

test('a rejected fetch is a failure, not an empty list', async () => {
	vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
	await expect(fetchOutgoingApprovals('OWNER')).rejects.toThrow('fetch failed');
});

test('bad JSON is a failure, not an empty list', async () => {
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>', { status: 200 })));
	await expect(fetchOutgoingApprovals('OWNER')).rejects.toThrow();
});

test.each([[{}], [{ approvals: null }], [{ approvals: 'none' }], [null]])(
	'a 200 answer without an approvals array (%j) is a failure, not an empty list',
	async (body) => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body)));
		await expect(fetchOutgoingApprovals('OWNER')).rejects.toThrow();
	}
);

test.each([['abc'], ['1.5'], [''], [undefined], [5]])(
	'an approval whose amount is not an integer string (%j) fails the lookup, never a hidden row',
	async (amount) => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(Response.json({ approvals: [live, { ...live, amount }] }))
		);
		await expect(fetchOutgoingApprovals('OWNER')).rejects.toThrow();
	}
);

test('a successful answer lists the live approvals, and an empty one is []', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn().mockResolvedValue(Response.json({ approvals: [live, { ...live, amount: '0' }] }))
	);
	await expect(fetchOutgoingApprovals('OWNER')).resolves.toEqual([live]);
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ approvals: [] })));
	await expect(fetchOutgoingApprovals('OWNER')).resolves.toEqual([]);
});

const twoPages = (second: () => Response) =>
	vi
		.fn()
		.mockImplementation(async (input: string | URL) =>
			new URL(String(input)).searchParams.get('next-token') === '1'
				? second()
				: Response.json({ approvals: [live], 'next-token': '1' })
		);

test('an approval on the second page is listed', async () => {
	const later = { ...live, spender: 'OTHER' };
	vi.stubGlobal(
		'fetch',
		twoPages(() => Response.json({ approvals: [later], 'next-token': null }))
	);
	await expect(fetchOutgoingApprovals('OWNER')).resolves.toEqual([live, later]);
});

test('a second page that cannot be read is a failure, not a shorter list', async () => {
	vi.stubGlobal(
		'fetch',
		twoPages(() => new Response('busy', { status: 503 }))
	);
	await expect(fetchOutgoingApprovals('OWNER')).rejects.toThrow();
});
