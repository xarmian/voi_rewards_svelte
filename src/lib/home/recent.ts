import { readable } from 'svelte/store';
import { INDEXER_SERVER } from '$lib/utils/algodServer';
import { createPoller } from '$lib/utils/poller';

export type RecentBlock = { proposer: string; timestamp: string; block: number };
export type RecentState = {
	blocks: RecentBlock[] | null;
	error: boolean;
	lastSuccess: number | null;
};

export function latest(res: RecentBlock[], n = 5): RecentBlock[] {
	return [...res].sort((a, b) => b.block - a.block).slice(0, n);
}

const RECENT_ROUNDS = 5;
const ADDRESS = /^[A-Z2-7]{58}$/;

/**
 * The newest indexed blocks: the indexer's round, then that round and the four before it,
 * header only. A round the indexer has not served yet (404) or without a proposer is left out.
 */
async function readRecentBlocks(fetch: typeof globalThis.fetch): Promise<RecentBlock[]> {
	const init: RequestInit = { signal: AbortSignal.timeout(10000), cache: 'no-store' };
	const health = await fetch(`${INDEXER_SERVER}/health`, init);
	if (!health.ok) throw new Error('Indexer health unavailable');
	const tip: unknown = (await health.json())?.round;
	if (typeof tip !== 'number' || !Number.isSafeInteger(tip) || tip < 1)
		throw new Error('Invalid indexer round');
	const rounds = Array.from({ length: Math.min(RECENT_ROUNDS, tip) }, (_, index) => tip - index);
	const results = await Promise.allSettled(
		rounds.map(async (round): Promise<RecentBlock> => {
			const response = await fetch(`${INDEXER_SERVER}/v2/blocks/${round}?header-only=true`, init);
			if (!response.ok) throw new Error(`Block ${round} unavailable`);
			const header = await response.json();
			const proposer: unknown = header?.proposer;
			const timestamp: unknown = header?.timestamp;
			if (
				typeof proposer !== 'string' ||
				!ADDRESS.test(proposer) ||
				typeof timestamp !== 'number' ||
				!Number.isSafeInteger(timestamp) ||
				timestamp <= 0
			)
				throw new Error(`Invalid block ${round}`);
			return { block: round, proposer, timestamp: new Date(timestamp * 1000).toISOString() };
		})
	);
	const blocks = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
	if (!blocks.length) throw new Error('Recent blocks unavailable');
	return latest(blocks);
}

export function createRecentBlocks({
	fetch,
	now,
	document,
	intervalMs = 30000
}: {
	fetch: typeof globalThis.fetch;
	now: () => number;
	document: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
	intervalMs?: number;
}) {
	let retry = () => Promise.resolve();
	const store = readable<RecentState>({ blocks: null, error: false, lastSuccess: null }, (set) => {
		let active = true;
		let state: RecentState = { blocks: null, error: false, lastSuccess: null };
		set(state);
		const poller = createPoller({
			visibility: document,
			task: async () => {
				try {
					const blocks = await readRecentBlocks(fetch);
					if (active) state = { blocks, error: false, lastSuccess: now() };
				} catch {
					if (active) state = { ...state, error: true };
				}
				if (active) set(state);
			}
		});
		retry = poller.run;
		poller.start(intervalMs);
		return () => {
			active = false;
			poller.destroy();
			retry = () => Promise.resolve();
		};
	});
	return { subscribe: store.subscribe, retry: () => retry() };
}
