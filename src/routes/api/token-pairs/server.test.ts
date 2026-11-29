import { expect, it, vi } from 'vitest';
import type { TokenPair } from '$lib/types/ohlcv.types';

const mocks = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('$lib/mimir', () => ({ mimirClient: mocks }));

import { GET } from './+server';

function pool(poolId: number, baseSymbol: string) {
	return {
		pool_id: poolId,
		token_a_id: 0,
		token_b_id: 123,
		token_a_symbol: 'VOI',
		token_b_symbol: baseSymbol,
		token_a_decimals: 6,
		token_b_decimals: 6
	};
}

function mockRows(data: ReturnType<typeof pool>[]) {
	const builder = {
		select: () => builder,
		abortSignal: () => builder,
		limit: () => builder,
		or: () => builder,
		order: () => builder,
		then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
			Promise.resolve({ data, error: null }).then(resolve, reject)
	};
	mocks.from.mockReturnValue(builder);
}

const event = () => ({ url: new URL('https://example.test/api/token-pairs') }) as never;

it('groups constructor, __proto__ and ordinary symbols as own JSON keys', async () => {
	const rows = [pool(1, 'constructor'), pool(2, '__proto__'), pool(3, 'ABC')];
	mockRows(rows);

	const response = await GET(event());
	expect(response.status).toBe(200);
	const body = await response.json();
	expect(body.total).toBe(rows.length);
	expect(Object.keys(body.groupedPairs)).toEqual(['constructor', '__proto__', 'ABC']);
	for (const row of rows) {
		expect(Object.hasOwn(body.groupedPairs, row.token_b_symbol)).toBe(true);
		const group = body.groupedPairs[row.token_b_symbol];
		expect(Array.isArray(group)).toBe(true);
		expect(group.map((pair: TokenPair) => pair.poolId)).toEqual([row.pool_id]);
	}
});

it('groups two pools with the same base symbol in input order', async () => {
	mockRows([pool(20, 'ABC'), pool(10, 'ABC')]);

	const response = await GET(event());
	expect(response.status).toBe(200);
	const body = await response.json();
	expect(Object.keys(body.groupedPairs)).toEqual(['ABC']);
	expect(body.groupedPairs.ABC).toHaveLength(2);
	expect(body.groupedPairs.ABC.map((pair: TokenPair) => pair.poolId)).toEqual([20, 10]);
});
