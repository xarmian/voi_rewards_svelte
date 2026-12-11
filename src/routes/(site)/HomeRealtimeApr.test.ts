import { expect, test, vi } from 'vitest';
import { render } from 'svelte/server';
import { MISSING } from '$lib/ds/format';
import { BALANCE_RANGE } from '$lib/rewards/transition';
import { realtimeApr } from '$lib/home/blockRewards';
import HomeRealtimeApr from './HomeRealtimeApr.svelte';
vi.mock('$lib/home/blockRewards', async (original) => ({
	...(await original<typeof import('$lib/home/blockRewards')>()),
	realtimeApr: vi.fn()
}));
const draw = (state: ReturnType<typeof realtimeApr>) => {
	vi.mocked(realtimeApr).mockReturnValue(state);
	return render(HomeRealtimeApr).body.replace(/<!--[\s\S]*?-->/g, '');
};
test('the home APR uses the qualified estimate, calculator link, and stale timestamp', () => {
	const html = draw({ kind: 'ready', apr: 7.315, asOf: Date.now() - 60000, stale: true });
	expect(html).toContain('Real-time APR');
	expect(html).toContain('7.32%');
	expect(html).toContain(`Estimated from the last 7 days, for eligible accounts, ${BALANCE_RANGE}`);
	expect(html).not.toContain('30 days');
	expect(html).toContain('href="/calculator"');
	expect(html).toContain('as of');
});
test('paused, missing and loading states remain distinct', () => {
	const paused = draw({ kind: 'paused' });
	expect(paused).toContain('Paused');
	expect(paused).toContain('Until the fee sink is refilled');
	const error = draw({ kind: 'error' });
	expect(error).toContain(MISSING);
	expect(error).toContain('Retry');
	expect(error).not.toContain('href="/calculator"');
	expect(draw({ kind: 'loading' })).toContain('Loading Real-time APR');
});
