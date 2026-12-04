import { assertEquals, assertAlmostEquals } from 'https://deno.land/std@0.168.0/testing/asserts.ts';
import { humbleSnapshot } from './humble.ts';

const catalog = { token_a_id: 395614, token_b_id: 390001 };
const agg = { latest_round: 100, latest_poolbal_a: 71.5, latest_poolbal_b: 1_000_000, sides: [] };

Deno.test('Humble prices both catalog orientations', () => {
	const forward = humbleSnapshot(catalog, agg, null);
	const reversed = humbleSnapshot(
		{ token_a_id: 0, token_b_id: 395614 },
		{
			...agg,
			latest_poolbal_a: agg.latest_poolbal_b,
			latest_poolbal_b: agg.latest_poolbal_a
		},
		null
	);
	assertEquals(forward?.trading_pair_id, 2);
	assertEquals(forward?.price, 7.15e-5);
	assertEquals(forward?.tvl, 143);
	assertEquals(reversed, forward);
});
Deno.test('Humble rejects missing or duplicate aUSDC', () => {
	assertEquals(humbleSnapshot({ token_a_id: 0, token_b_id: 390001 }, agg, null), null);
	assertEquals(humbleSnapshot({ token_a_id: 395614, token_b_id: 395614 }, agg, null), null);
});
Deno.test('Humble rejects invalid reserves and missing latest round', () => {
	for (const reserve of [0, -1, NaN, Infinity, null]) {
		assertEquals(humbleSnapshot(catalog, { ...agg, latest_poolbal_a: reserve }, null), null);
		assertEquals(humbleSnapshot(catalog, { ...agg, latest_poolbal_b: reserve }, null), null);
	}
	assertEquals(humbleSnapshot(catalog, { ...agg, latest_round: null }, null), null);
});
Deno.test('Humble sums only the aUSDC side of each swap direction', () => {
	const snapshot = humbleSnapshot(
		catalog,
		{
			...agg,
			sides: [
				{
					base_token_id: 395614,
					quote_token_id: 390001,
					volume_base_24h: 10,
					volume_quote_24h: 100000
				},
				{
					base_token_id: 390001,
					quote_token_id: 395614,
					volume_base_24h: 200000,
					volume_quote_24h: 20
				},
				{ base_token_id: 0, quote_token_id: 390001, volume_base_24h: 5, volume_quote_24h: 5 }
			]
		},
		null
	);
	assertEquals(snapshot?.volume_24h, 30);
});
Deno.test('Humble computes price changes from a nonzero historical price', () => {
	const snapshot = humbleSnapshot(catalog, agg, 6.5e-5);
	assertAlmostEquals(snapshot!.price_change_24h!, 6.5e-6);
	assertAlmostEquals(snapshot!.price_change_percentage_24h!, 10);
	for (const history of [null, 0]) {
		const missing = humbleSnapshot(catalog, agg, history);
		assertEquals(missing?.price_change_24h, undefined);
		assertEquals(missing?.price_change_percentage_24h, undefined);
	}
});

Deno.test('Humble stores no-volume as null so no volume-weighted formula prices it at zero', () => {
	assertEquals(humbleSnapshot(catalog, agg, null)?.volume_24h, null);
});
