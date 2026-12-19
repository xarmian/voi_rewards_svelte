import { ARC200_MAX_ROUND_WINDOW } from '$lib/wallet/arc200Export';
import { ARC72_MAX_ROUND_WINDOW, ARC72_PAGE_LIMIT } from '$lib/wallet/arc72Export';
export { ARC200_MAX_ROUND_WINDOW };

function isIntegerString(value: string): boolean {
	return value.length > 0 && !/\D/.test(value);
}

function parseInteger(value: string, min: number, max = Infinity): number | null {
	if (!isIntegerString(value)) return null;
	const number = Number(value);
	return Number.isSafeInteger(number) && number >= min && number <= max ? number : null;
}

export function validatePhase2Pagination(
	params: URLSearchParams
): { page: number; pageSize: number } | { error: string } {
	for (const key of ['page', 'pageSize']) {
		if (params.getAll(key).length > 1) return { error: `Duplicate parameter: ${key}` };
	}
	const page = parseInteger(params.get('page') ?? '1', 1, 1_000_000);
	if (page === null) return { error: 'page must be an integer between 1 and 1000000' };
	const pageSize = parseInteger(params.get('pageSize') ?? '1000', 1, 1000);
	if (pageSize === null) return { error: 'pageSize must be an integer between 1 and 1000' };
	return { page, pageSize };
}

export function parseAddress(value: string): string | null {
	return value.length === 58 && /^[A-Z2-7]{58}$/.test(value) ? value : null;
}

function parseAddressArray(value: string): string[] | null {
	if (!value.startsWith('{') || !value.endsWith('}')) return null;
	const addresses = value.slice(1, -1).split(',');
	return addresses.length >= 1 && addresses.length <= 10 && addresses.every(parseAddress)
		? addresses
		: null;
}

type RpcParam = string | number | string[];
type ParamParser = (value: string) => RpcParam | null;

const mimirSchemas: Record<string, Record<string, ParamParser>> = {
	get_online_account_count: {},
	get_arc200_tokens: {
		contractId: (value) => (parseInteger(value, 1) === null ? null : value),
		limit: (value) => parseInteger(value, 1, 1),
		'next-token': (value) => parseInteger(value, 0, 0)
	},
	get_tx_counts: {
		p_period: (value) => (value === 'day' || value === 'week' ? value : null),
		p_n: (value) => parseInteger(value, 1, 60)
	},
	get_arc200_transfers: {
		p_contractid: (value) => parseInteger(value, 0),
		p_user: parseAddress,
		p_limit: (value) => parseInteger(value, 1, 100),
		p_offset: (value) => parseInteger(value, 0, 100000)
	},
	get_arc72_transfers: {
		user: parseAddress,
		'min-round': (value) => parseInteger(value, 1),
		'max-round': (value) => parseInteger(value, 1),
		limit: (value) => parseInteger(value, ARC72_PAGE_LIMIT, ARC72_PAGE_LIMIT),
		'next-token': (value) => parseInteger(value, 0, 0)
	},
	get_account_transactions_multi: {
		from_addresses: parseAddressArray,
		to_address: parseAddress
	},
	get_block_rewards: {
		p_address: parseAddress,
		p_before_round: (value) => parseInteger(value, 1),
		p_limit: (value) => parseInteger(value, 1, 1000)
	},
	get_block_rewards_daily: {
		p_address: parseAddress,
		p_days: (value) => parseInteger(value, 1, 90)
	},
	get_block_rewards_network_daily: {
		p_days: (value) => parseInteger(value, 1, 31)
	},
	get_block_rewards_network_weekly: {
		p_weeks: (value) => parseInteger(value, 1, 104)
	},
	get_block_rewards_proposer_weekly: {
		// Block rewards started in the week of epoch 104; the reward schedule has 1042 epochs.
		p_epoch: (value) => parseInteger(value, 104, 1042),
		p_limit: (value) => parseInteger(value, 1, 500)
	}
};

export function validateMimirParams(
	searchParams: URLSearchParams
): { action: string; params: Record<string, RpcParam> } | { error: string } {
	const seen = new Set<string>();
	for (const key of searchParams.keys()) {
		if (seen.has(key)) return { error: `Duplicate parameter: ${key}` };
		seen.add(key);
	}
	const action = searchParams.get('action') ?? 'get_online_account_count';
	if (!Object.keys(mimirSchemas).includes(action)) {
		return {
			error: `Invalid action. Allowed actions are: ${Object.keys(mimirSchemas).join(', ')}`
		};
	}
	const userOnly = action === 'get_arc200_transfers' && !searchParams.has('p_contractid');
	const schema = userOnly
		? {
				p_user: parseAddress,
				p_limit: mimirSchemas.get_arc200_transfers.p_limit,
				p_offset: (value: string) => parseInteger(value, 0, 0),
				p_min_round: (value: string) => parseInteger(value, 1),
				p_max_round: (value: string) => parseInteger(value, 1)
			}
		: mimirSchemas[action];
	for (const key of searchParams.keys()) {
		if (key !== 'action' && !Object.keys(schema).includes(key)) {
			return { error: `Unknown parameter: ${key}` };
		}
	}

	const params: Record<string, RpcParam> = {};
	for (const [key, parse] of Object.entries(schema)) {
		const value = searchParams.get(key);
		if (value === null) return { error: `Missing required parameter: ${key}` };
		const parsed = parse(value);
		if (parsed === null) return { error: `Invalid parameter: ${key}` };
		params[key] = parsed;
	}
	if (
		userOnly &&
		(Number(params.p_min_round) > Number(params.p_max_round) ||
			Number(params.p_max_round) - Number(params.p_min_round) > ARC200_MAX_ROUND_WINDOW)
	)
		return { error: 'Invalid ARC-200 round window' };
	if (
		action === 'get_arc72_transfers' &&
		(Number(params['min-round']) > Number(params['max-round']) ||
			Number(params['max-round']) - Number(params['min-round']) > ARC72_MAX_ROUND_WINDOW)
	)
		return { error: 'Invalid ARC-72 round window' };
	return { action, params };
}

export function pgrstQuote(value: string): string {
	return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function validateTokenSearch(value: string | null, parameter: string): string | null {
	if (value !== null && value.length > 64) {
		return `${parameter} must contain at most 64 characters`;
	}
	// PostgREST reads * as a LIKE wildcard even inside quotes, so it cannot be matched literally.
	if (value !== null && value.includes('*')) {
		return `${parameter} must not contain *`;
	}
	return null;
}

export function validateTokenIdList(value: string | null): { ids: number[] } | { error: string } {
	if (value === null || value.trim() === '') {
		return { error: 'tokenIds parameter is required' };
	}
	const ids: number[] = [];
	const seen = new Set<number>();
	for (const part of value.split(',')) {
		const id = parseInteger(part.trim(), 0);
		if (id === null) {
			return {
				error: 'tokenIds must be a comma-separated list of non-negative safe integers'
			};
		}
		if (!seen.has(id)) {
			seen.add(id);
			ids.push(id);
		}
	}
	if (ids.length > 100) {
		return { error: 'tokenIds must contain at most 100 ids' };
	}
	return { ids };
}

export function validateTokenInfoTokenId(
	value: string | null
): { tokenId: number | null } | { error: string } {
	// An absent or empty tokenId falls back to the symbol lookup, as before validation existed.
	if (value === null || value === '') return { tokenId: null };
	const tokenId = parseInteger(value, 0);
	if (tokenId === null) return { error: 'tokenId must be a non-negative safe integer' };
	return { tokenId };
}

// get_price_history takes an integer, so keep the id within the PostgreSQL int4 range.
export function validateTradingPairId(
	value: string | null
): { tradingPairId: string | null } | { error: string } {
	if (value === null || value === 'null') return { tradingPairId: null };
	const tradingPairId = parseInteger(value, 0, 2_147_483_647);
	if (tradingPairId === null) {
		return { error: 'trading_pair_id must be an integer between 0 and 2147483647' };
	}
	return { tradingPairId: String(tradingPairId) };
}

export function validateTokenPairFilters(params: URLSearchParams): string | null {
	const tokenId = params.get('tokenId');
	// An empty tokenId is ignored by the handler, as before validation existed.
	if (tokenId !== null && tokenId !== '' && parseInteger(tokenId, 0) === null) {
		return 'tokenId must be a non-negative safe integer';
	}
	return (
		validateTokenSearch(params.get('q'), 'q') ??
		validateTokenSearch(params.get('tokenSymbol'), 'tokenSymbol')
	);
}

export function validateTokenPairIds(baseTokenId: unknown, quoteTokenId: unknown): string | null {
	for (const [key, value] of Object.entries({ baseTokenId, quoteTokenId })) {
		if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
			return `${key} must be a non-negative safe integer`;
		}
	}
	return null;
}
