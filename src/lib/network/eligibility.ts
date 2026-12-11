/** Which online accounts can earn block rewards now, and how much they hold (micro-VOI). */
export type Eligibility = {
	asOf: string;
	inBand: number;
	eligibleInBand: number;
	onlineStake: number;
	eligibleStake: number;
	eligibleAddresses: Set<string>;
};

/** As long as the server keeps a count, so a page opened later in the visit reads again. */
const REUSE_MS = 10 * 60 * 1000;
let shared: { promise: Promise<Eligibility>; startedAt: number } | null = null;

function parse(body: unknown): Eligibility | null {
	if (typeof body !== 'object' || body === null) return null;
	const { asOf, inBand, eligibleInBand, onlineStake, eligibleStake, eligibleAddresses } =
		body as Record<string, unknown>;
	const isNumber = (value: unknown): value is number => Number.isFinite(value);
	if (typeof asOf !== 'string' || !Number.isFinite(Date.parse(asOf))) return null;
	if (!isNumber(inBand) || !isNumber(eligibleInBand)) return null;
	if (!isNumber(onlineStake) || !isNumber(eligibleStake) || eligibleStake > onlineStake)
		return null;
	if (
		!Array.isArray(eligibleAddresses) ||
		!eligibleAddresses.every((address): address is string => typeof address === 'string')
	)
		return null;
	return {
		asOf,
		inBand,
		eligibleInBand,
		onlineStake,
		eligibleStake,
		eligibleAddresses: new Set(eligibleAddresses)
	};
}

async function read(): Promise<Eligibility> {
	const response = await fetch('/api/eligibility-count');
	const eligibility = response.ok ? parse(await response.json()) : null;
	if (!eligibility) throw new Error('Reward eligibility is unavailable');
	return eligibility;
}

/**
 * Browser only: callers on a page share one read. A failed read is dropped so the next caller tries
 * again, and `force` starts a new one.
 */
export function loadEligibility(force = false): Promise<Eligibility> {
	if (!force && shared && Date.now() - shared.startedAt < REUSE_MS) return shared.promise;
	const entry = { promise: read(), startedAt: Date.now() };
	shared = entry;
	entry.promise.catch(() => {
		if (shared === entry) shared = null;
	});
	return entry.promise;
}
