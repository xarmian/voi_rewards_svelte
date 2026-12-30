import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { TrackingDependencies } from '$lib/chain/sendAndConfirm';
import { createClaimTracker, noticeLines, settleClaim, type PendingClaim } from './pendingClaims';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const claim: PendingClaim = { approvalIds: ['APPROVAL'], txId: 'TX', lastValid: 95 };
const unknown: TrackingDependencies = {
	pendingInfo: async () => ({}),
	algodRound: async () => 90,
	indexerHasBlock: async () => false,
	indexerSearch: async () => ({ 'current-round': 90, transactions: [] })
};

// Follows the claim for ten seconds, and applies what is reported as the components do.
async function follow(deps: Partial<TrackingDependencies>) {
	let claims = [claim];
	const settled = vi.fn((txId: string, status: 'confirmed' | 'expired') => {
		claims = settleClaim(claims, txId, status);
	});
	const tracker = createClaimTracker({ ...unknown, ...deps }, settled);
	tracker.sync(claims);
	await vi.advanceTimersByTimeAsync(10_000);
	tracker.stop();
	await vi.advanceTimersByTimeAsync(0);
	return { claims, settled };
}

test('a claim that confirms is reported as settled and leaves the notice', async () => {
	const { claims, settled } = await follow({
		pendingInfo: async () => ({ 'confirmed-round': 91 })
	});
	expect(settled).toHaveBeenCalledExactlyOnceWith('TX', 'confirmed');
	expect(claims).toEqual([]);
});

test('a claim that expires says so and no longer counts as unconfirmed', async () => {
	const { claims, settled } = await follow({
		algodRound: async () => 100,
		indexerHasBlock: async () => true,
		indexerSearch: async () => ({ 'current-round': 100, transactions: [] })
	});
	expect(settled).toHaveBeenCalledExactlyOnceWith('TX', 'expired');
	expect(noticeLines(claims)).toEqual([
		{ text: 'Your claim did not go through. You can claim again.', txId: 'TX' }
	]);
});

test('a claim whose outcome is still unknown changes nothing', async () => {
	const { claims, settled } = await follow({});
	expect(settled).not.toHaveBeenCalled();
	expect(claims).toEqual([claim]);
	expect(settleClaim(claims, 'TX', 'pending')).toBe(claims);
	expect(noticeLines(claims)[0].text).toBe(
		'Your claim was sent but is not confirmed yet. Check the transaction before you claim again.'
	);
});
