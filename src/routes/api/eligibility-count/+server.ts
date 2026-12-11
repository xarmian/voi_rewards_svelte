import { json } from '@sveltejs/kit';
import {
	COUNT_DEADLINE_MS,
	countEligibility,
	type EligibilityCount
} from '$lib/server/eligibilityCount';
import { withDeadline } from '$lib/server/fetchWithTimeout';
import { CACHE_TTL, publicCache } from '$lib/server/httpCache';
import type { RequestHandler } from './$types';

const CACHE_DURATION = 10 * 60 * 1000;
// The count labels individual accounts, so a failing recount may not serve an old one for long.
const MAX_AGE = 60 * 60 * 1000;
let cached: EligibilityCount | null = null;
let lastFetched = 0;
let pending: Promise<EligibilityCount> | null = null;

export const GET: RequestHandler = async () => {
	try {
		if (!cached || Date.now() - lastFetched >= CACHE_DURATION) {
			pending ??= withDeadline((signal) => countEligibility({ signal }), COUNT_DEADLINE_MS)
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
	} catch (error) {
		console.error('Error counting reward eligibility:', error);
		if (!cached || Date.now() - lastFetched >= MAX_AGE) {
			return json(
				{ error: 'Eligibility count unavailable' },
				{ status: 502, headers: { 'Cache-Control': 'no-store' } }
			);
		}
	}
	const policy = CACHE_TTL['eligibility-count'];
	return json(cached, { headers: publicCache(policy.sMaxAge, policy.staleWhileRevalidate) });
};
