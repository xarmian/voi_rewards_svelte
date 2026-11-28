import { json } from '@sveltejs/kit';
import { countEligibility, type EligibilityCount } from '$lib/server/eligibilityCount';
import { CACHE_TTL, publicCache } from '$lib/server/httpCache';
import type { RequestHandler } from './$types';

const CACHE_DURATION = 10 * 60 * 1000;
let cached: EligibilityCount | null = null;
let lastFetched = 0;
let pending: Promise<EligibilityCount> | null = null;

export const GET: RequestHandler = async () => {
	try {
		if (!cached || Date.now() - lastFetched >= CACHE_DURATION) {
			pending ??= countEligibility()
				.then((count) => {
					cached = count;
					lastFetched = Date.now();
					return count;
				})
				.finally(() => {
					pending = null;
				});
			await pending;
		}
		const policy = CACHE_TTL['eligibility-count'];
		return json(cached, { headers: publicCache(policy.sMaxAge, policy.staleWhileRevalidate) });
	} catch (error) {
		console.error('Error counting reward eligibility:', error);
		return json(
			{ error: 'Eligibility count unavailable' },
			{ status: 502, headers: { 'Cache-Control': 'no-store' } }
		);
	}
};
