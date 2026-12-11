import { afterEach, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import type { Eligibility } from './eligibility';
import { createEligibilitySource } from './eligibilitySource.svelte';

const value: Eligibility = {
	asOf: '2026-12-10T12:00:00.000Z',
	inBand: 131,
	eligibleInBand: 96,
	onlineStake: 500,
	eligibleStake: 300,
	eligibleAddresses: new Set(['A'])
};
let dispose: (() => void) | undefined;
afterEach(() => {
	dispose?.();
	dispose = undefined;
});
async function settle() {
	for (let i = 0; i < 12; i++) await Promise.resolve();
	flushSync();
}

it('loads once, reports a failure without a value, and forces a retry', async () => {
	const load = vi
		.fn<(force?: boolean) => Promise<Eligibility>>()
		.mockRejectedValueOnce(new Error('down'))
		.mockResolvedValueOnce(value);
	let eligibility!: ReturnType<typeof createEligibilitySource>;
	dispose = $effect.root(() => {
		eligibility = createEligibilitySource(load);
	});
	expect(eligibility.source).toEqual({ state: 'loading' });
	flushSync();
	await settle();
	expect(load.mock.calls).toEqual([[false]]);
	expect(eligibility.source).toEqual({ state: 'error', error: 'down' });
	eligibility.retry();
	expect(eligibility.source).toEqual({ state: 'loading' });
	await settle();
	expect(load).toHaveBeenLastCalledWith(true);
	expect(eligibility.source).toMatchObject({ state: 'ready', value });
});
