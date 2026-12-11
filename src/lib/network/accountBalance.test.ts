import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { fetchBalance } from './accountBalance';

const addr = 'QKCTN6IX3TFNGN6LXSBNQQERXZUUXNDRTQWDTQBMHBZOTXLYJCEABU6ZX4';

test('balance reads one algod account without assets or apps and converts microVOI', async () => {
	const fetchFn = vi.fn(async () => Response.json({ address: addr, amount: 240750994658408 }));
	assert.equal(await fetchBalance(addr, fetchFn), 240750994.658408);
	assert.deepEqual(fetchFn.mock.calls, [
		[`https://mainnet-api.voi.nodely.dev/v2/accounts/${addr}?exclude=all`]
	]);
});

test('a failed or malformed algod response rejects instead of showing 0 VOI', async () => {
	await assert.rejects(fetchBalance(addr, async () => new Response('no', { status: 404 })));
	await assert.rejects(fetchBalance(addr, async () => Response.json({ address: addr })));
	await assert.rejects(fetchBalance(addr, async () => Response.json({ amount: Number.NaN })));
});

test('a negative balance is refused', async () => {
	await assert.rejects(fetchBalance(addr, async () => Response.json({ amount: -1 })));
});
