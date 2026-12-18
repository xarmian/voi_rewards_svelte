import { json } from '@sveltejs/kit';
import { mimirClient } from '$lib/mimir';
import { UPSTREAM_TIMEOUT_MS, withDeadline } from '$lib/server/fetchWithTimeout';
import { CACHE_TTL, publicCache } from '$lib/server/httpCache';
import { parseAddress } from '$lib/server/validate';
import { INDEXER_SERVER } from '$lib/utils/algodServer';
import type { RequestEvent } from './$types';

const PAGE_SIZE = 1000;
const MAX_PAGES = 10;
const PROPOSALS_DEADLINE_MS = 15_000;
const cors = { 'Access-Control-Allow-Origin': '*' };
const uncached = { ...cors, 'Cache-Control': 'no-store' };
const cached = {
	...cors,
	...publicCache(CACHE_TTL.proposers.sMaxAge, CACHE_TTL.proposers.staleWhileRevalidate)
};

function failure(status: number, error: string) {
	return json({ error }, { status, headers: uncached });
}

function summaryNumber(value: unknown): number {
	const number = typeof value === 'string' && value.trim() ? Number(value) : value;
	if (typeof number !== 'number' || !Number.isFinite(number)) {
		throw new Error('Invalid proposer summary');
	}
	return number;
}

async function walletDetails(wallet: string, caller: AbortSignal) {
	const details = {
		total_blocks: null,
		first_block: null,
		last_block: null,
		last_vote_block: null,
		last_vote_timestamp: null,
		vote_count: null
	};
	try {
		const signal = AbortSignal.any([caller, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]);
		const { data, error } = await mimirClient
			.rpc('get_proposer_summary', { p_address: wallet })
			.abortSignal(signal);
		signal.throwIfAborted();
		if (error) throw error;
		const row = data?.[0];
		if (!row) throw new Error('Missing proposer summary');

		const last_block = row.last_round === null ? null : summaryNumber(row.last_round);
		if (row.complete !== true) {
			return json({ ...details, last_block }, { headers: uncached });
		}
		return json(
			{
				...details,
				total_blocks: summaryNumber(row.total_blocks),
				first_block: row.first_round === null ? null : summaryNumber(row.first_round),
				last_block
			},
			{ headers: cached }
		);
	} catch (error) {
		console.error('Failed to read proposer summary', error);
		return json(details, { headers: uncached });
	}
}

async function proposals(wallet: string, start: string, signal: AbortSignal) {
	const url = new URL('/v2/block-headers', INDEXER_SERVER);
	url.searchParams.set('proposers', wallet);
	// after-time is exclusive, so ask from one second earlier to include a block at midnight.
	const startSeconds = Date.parse(`${start}T00:00:00Z`) / 1000;
	url.searchParams.set(
		'after-time',
		new Date((startSeconds - 1) * 1000).toISOString().replace('.000Z', 'Z')
	);
	url.searchParams.set('limit', String(PAGE_SIZE));
	const days: Record<string, number[]> = {};

	for (let page = 1; page <= MAX_PAGES; page++) {
		signal.throwIfAborted();
		// One deadline per page covers both the response and its body.
		const data = await withDeadline(async (pageDeadline) => {
			const response = await fetch(url.href, {
				signal: AbortSignal.any([signal, pageDeadline])
			});
			if (!response.ok) throw new Error('Indexer request failed');
			return response.json();
		}, UPSTREAM_TIMEOUT_MS);
		signal.throwIfAborted();
		if (!Array.isArray(data?.blocks)) throw new Error('Invalid block headers');
		for (const { round, timestamp } of data.blocks) {
			if (!Number.isInteger(round) || !Number.isFinite(timestamp)) {
				throw new Error('Invalid block header');
			}
			if (timestamp < startSeconds) continue;
			const day = new Date(timestamp * 1000).toISOString().slice(0, 10);
			(days[day] ??= []).push(round);
		}

		// Follow the continuation token on every nonempty page, even a short one.
		const next = data['next-token'];
		if (data.blocks.length === 0 || !next) break;
		if (page === MAX_PAGES) {
			return failure(422, 'Too many blocks since start; choose a later start date');
		}
		url.searchParams.set('next', next);
	}

	const result: Record<string, number[]> = {};
	for (const day of Object.keys(days).sort()) {
		result[day] = days[day].sort((a, b) => a - b);
	}
	return json(result, { headers: cached });
}

export async function GET({ url, request }: RequestEvent) {
	const params = url.searchParams;
	for (const key of ['action', 'wallet', 'start']) {
		if (params.getAll(key).length > 1) return failure(400, `Duplicate parameter: ${key}`);
	}
	const action = params.get('action');
	if (action !== 'walletDetails' && action !== 'proposals') {
		return failure(410, 'This action is no longer available');
	}
	const wallet = parseAddress(params.get('wallet') ?? '');
	if (!wallet) return failure(400, 'wallet must be a 58-character Voi address');
	if (action === 'walletDetails') return walletDetails(wallet, request.signal);

	const start =
		params.get('start') ?? new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
	if (
		!/^\d{4}-\d{2}-\d{2}$/.test(start) ||
		!Number.isFinite(Date.parse(start)) ||
		new Date(start).toISOString().slice(0, 10) !== start
	) {
		return failure(400, 'start must be a date in YYYY-MM-DD form');
	}
	try {
		return await withDeadline(
			(deadline) => proposals(wallet, start, AbortSignal.any([request.signal, deadline])),
			PROPOSALS_DEADLINE_MS
		);
	} catch {
		return failure(502, 'Upstream indexer unavailable');
	}
}
