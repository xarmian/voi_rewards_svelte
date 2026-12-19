import { expect, it } from 'vitest';
import {
	parseAddress,
	validateMimirParams,
	validateTokenIdList,
	validateTokenInfoTokenId,
	validateTradingPairId
} from './validate';
const A = 'A'.repeat(58);
it('accepts only uppercase 58-character addresses in the Voi alphabet', () => {
	expect(parseAddress(A)).toBe(A);
	expect(parseAddress(A.toLowerCase())).toBeNull();
	expect(parseAddress(A.slice(1))).toBeNull();
	expect(parseAddress('0'.repeat(58))).toBeNull();
});

const base = `action=get_arc200_transfers&p_user=${A}&p_limit=100&p_offset=0`;
const validate = (query: string) => validateMimirParams(new URLSearchParams(query));
it('accepts user-only transfers only within positive bounded safe round windows', () => {
	expect(validate(base + '&p_min_round=1&p_max_round=1000001')).toEqual({
		action: 'get_arc200_transfers',
		params: { p_user: A, p_limit: 100, p_offset: 0, p_min_round: 1, p_max_round: 1000001 }
	});
	for (const bounds of [
		'',
		'&p_max_round=100',
		'&p_min_round=1',
		'&p_min_round=0&p_max_round=1',
		'&p_min_round=2&p_max_round=1',
		'&p_min_round=1&p_max_round=1000002',
		'&p_min_round=1&p_max_round=9007199254740992'
	])
		expect(validate(base + bounds)).toHaveProperty('error');
});
it('preserves the exact existing contract and user schema, including zero contract and offset ceiling', () => {
	expect(validate(base + '&p_contractid=0')).toEqual({
		action: 'get_arc200_transfers',
		params: { p_contractid: 0, p_user: A, p_limit: 100, p_offset: 0 }
	});
	expect(
		validate(base.replace('p_offset=0', 'p_offset=100000') + '&p_contractid=7')
	).not.toHaveProperty('error');
	for (const key of ['p_min_round', 'p_max_round'])
		expect(validate(base + `&p_contractid=7&${key}=1`)).toEqual({
			error: `Unknown parameter: ${key}`
		});
});
it.each([
	'p_limit=0',
	'p_limit=101',
	'p_offset=100001',
	'p_offset=9007199254740992',
	'p_contractid=-1'
])('rejects invalid legacy parameters %s', (param) => {
	const params = new URLSearchParams(base + '&p_contractid=1');
	const [key, value] = param.split('=');
	params.set(key, value);
	expect(validateMimirParams(params)).toHaveProperty('error');
});
it('retains duplicate, unknown and unrelated required-parameter checks', () => {
	for (const query of [
		base + '&p_contractid=1&p_user=' + A,
		base + '&p_contractid=1&other=1',
		'action=get_tx_counts&p_period=day',
		'action=get_account_transactions_multi'
	])
		expect(validate(query)).toHaveProperty('error');
});
it('accepts exactly one positive token ID and fixed pagination', () => {
	const query = 'action=get_arc200_tokens&contractId=7&limit=1&next-token=0';
	expect(validate(query)).toEqual({
		action: 'get_arc200_tokens',
		params: { contractId: '7', limit: 1, 'next-token': 0 }
	});
	for (const invalid of [
		query.replace('=7', '=0'),
		query.replace('=7', '=1,2'),
		query.replace('=7', '=9007199254740992'),
		query.replace('limit=1', 'limit=2'),
		query.replace('next-token=0', 'next-token=1'),
		query + '&verified=true',
		query + '&contractId=8',
		query.replace('&limit=1', '')
	])
		expect(validate(invalid)).toHaveProperty('error');
});

it('refuses a nonzero offset for user-only transfers', () => {
	expect(
		validate(base.replace('p_offset=0', 'p_offset=1') + '&p_min_round=1&p_max_round=100')
	).toEqual({ error: 'Invalid parameter: p_offset' });
});
it('accepts offset zero for user-only transfers', () => {
	expect(validate(base + '&p_min_round=1&p_max_round=100')).toEqual({
		action: 'get_arc200_transfers',
		params: { p_user: A, p_limit: 100, p_offset: 0, p_min_round: 1, p_max_round: 100 }
	});
});
const MAX = String(Number.MAX_SAFE_INTEGER);
const blockRewards = `action=get_block_rewards&p_address=${A}&p_before_round=${MAX}&p_limit=1000`;
const blockRewardsDaily = `action=get_block_rewards_daily&p_address=${A}&p_days=90`;
const networkDaily = 'action=get_block_rewards_network_daily&p_days=31';
const networkWeekly = 'action=get_block_rewards_network_weekly&p_weeks=104';
const proposerWeekly = 'action=get_block_rewards_proposer_weekly&p_epoch=1042&p_limit=500';
it('accepts block reward pages, including the first-page safe-integer cursor', () => {
	expect(validate(blockRewards)).toEqual({
		action: 'get_block_rewards',
		params: { p_address: A, p_before_round: Number.MAX_SAFE_INTEGER, p_limit: 1000 }
	});
	expect(validate(blockRewards.replace(`=${MAX}`, '=1').replace('=1000', '=1'))).toEqual({
		action: 'get_block_rewards',
		params: { p_address: A, p_before_round: 1, p_limit: 1 }
	});
});
it('accepts account and network daily block reward totals', () => {
	expect(validate(blockRewardsDaily)).toEqual({
		action: 'get_block_rewards_daily',
		params: { p_address: A, p_days: 90 }
	});
	expect(validate(networkDaily)).toEqual({
		action: 'get_block_rewards_network_daily',
		params: { p_days: 31 }
	});
	expect(validate(networkDaily.replace('=31', '=1'))).toEqual({
		action: 'get_block_rewards_network_daily',
		params: { p_days: 1 }
	});
});
it('accepts network and proposer weekly block reward totals at their bounds', () => {
	for (const weeks of [1, 104])
		expect(validate(networkWeekly.replace('=104', `=${weeks}`))).toEqual({
			action: 'get_block_rewards_network_weekly',
			params: { p_weeks: weeks }
		});
	expect(validate(proposerWeekly)).toEqual({
		action: 'get_block_rewards_proposer_weekly',
		params: { p_epoch: 1042, p_limit: 500 }
	});
	expect(
		validate(proposerWeekly.replace('p_epoch=1042', 'p_epoch=104').replace('=500', '=1'))
	).toEqual({
		action: 'get_block_rewards_proposer_weekly',
		params: { p_epoch: 104, p_limit: 1 }
	});
});
it.each([
	blockRewards.replace('p_limit=1000', 'p_limit=1001'),
	blockRewards.replace('p_limit=1000', 'p_limit=0'),
	blockRewards.replace(`p_before_round=${MAX}`, 'p_before_round=0'),
	blockRewards.replace(`p_before_round=${MAX}`, 'p_before_round=9007199254740992'),
	blockRewards.replace(A, 'a'.repeat(58)),
	blockRewards.replace(`&p_address=${A}`, ''),
	blockRewards.replace(`&p_before_round=${MAX}`, ''),
	blockRewards.replace('&p_limit=1000', ''),
	blockRewards + '&p_days=1',
	blockRewardsDaily.replace('p_days=90', 'p_days=91'),
	blockRewardsDaily.replace('p_days=90', 'p_days=0'),
	blockRewardsDaily.replace(A, 'A'.repeat(57)),
	blockRewardsDaily.replace(`&p_address=${A}`, ''),
	blockRewardsDaily.replace('&p_days=90', ''),
	blockRewardsDaily + '&p_limit=1',
	networkDaily.replace('p_days=31', 'p_days=32'),
	networkDaily.replace('p_days=31', 'p_days=0'),
	networkDaily.replace('&p_days=31', ''),
	networkDaily + `&p_address=${A}`,
	networkWeekly.replace('p_weeks=104', 'p_weeks=105'),
	networkWeekly.replace('p_weeks=104', 'p_weeks=0'),
	networkWeekly.replace('p_weeks=104', 'p_weeks=1.5'),
	networkWeekly.replace('&p_weeks=104', ''),
	networkWeekly + '&p_days=1',
	proposerWeekly.replace('p_epoch=1042', 'p_epoch=1043'),
	proposerWeekly.replace('p_epoch=1042', 'p_epoch=103'),
	proposerWeekly.replace('p_epoch=1042', 'p_epoch=latest'),
	proposerWeekly.replace('p_limit=500', 'p_limit=501'),
	proposerWeekly.replace('p_limit=500', 'p_limit=0'),
	proposerWeekly.replace('&p_epoch=1042', ''),
	proposerWeekly.replace('&p_limit=500', ''),
	proposerWeekly + '&p_weeks=1'
])('rejects invalid block reward query %s', (query) => {
	expect(validate(query)).toHaveProperty('error');
});
it('still accepts offset 100 for contract and user transfers', () => {
	expect(validate(base.replace('p_offset=0', 'p_offset=100') + '&p_contractid=7')).toEqual({
		action: 'get_arc200_transfers',
		params: { p_contractid: 7, p_user: A, p_limit: 100, p_offset: 100 }
	});
});
const arc72 = `action=get_arc72_transfers&user=${A}&min-round=1&max-round=1000001&limit=1000&next-token=0`;
it('accepts a bounded ARC-72 user window with fixed limit and zero offset', () => {
	expect(validate(arc72)).toEqual({
		action: 'get_arc72_transfers',
		params: { user: A, 'min-round': 1, 'max-round': 1000001, limit: 1000, 'next-token': 0 }
	});
	expect(validate(arc72.replace('max-round=1000001', 'max-round=1'))).toEqual({
		action: 'get_arc72_transfers',
		params: { user: A, 'min-round': 1, 'max-round': 1, limit: 1000, 'next-token': 0 }
	});
});
it.each([
	arc72.replace('max-round=1000001', 'max-round=1000002'),
	arc72.replace('min-round=1&max-round=1000001', 'min-round=3&max-round=2'),
	arc72.replace('min-round=1', 'min-round=0'),
	arc72.replace('max-round=1000001', 'max-round=9007199254740992'),
	arc72.replace('max-round=1000001', 'max-round=-1'),
	arc72.replace('max-round=1000001', 'max-round=1.5'),
	arc72.replace('next-token=0', 'next-token=1'),
	arc72.replace('next-token=0', 'next-token=1000'),
	arc72.replace('next-token=0', 'next-token='),
	arc72.replace('limit=1000', 'limit=999'),
	arc72.replace('limit=1000', 'limit=1001'),
	arc72.replace('limit=1000', 'limit=100'),
	arc72.replace(A, 'a'.repeat(58)),
	arc72.replace(A, 'A'.repeat(57)),
	arc72 + '&user=' + A
])('refuses invalid ARC-72 query %s', (query) => {
	expect(validate(query)).toHaveProperty('error');
});
it('names the refused ARC-72 round window', () => {
	expect(validate(arc72.replace('max-round=1000001', 'max-round=1000002'))).toEqual({
		error: 'Invalid ARC-72 round window'
	});
});
it.each(['user', 'min-round', 'max-round', 'limit', 'next-token'])(
	'requires the ARC-72 parameter %s',
	(key) => {
		const params = new URLSearchParams(arc72);
		params.delete(key);
		expect(validateMimirParams(params)).toEqual({ error: `Missing required parameter: ${key}` });
	}
);
it.each(['contractId', 'tokenId', 'from', 'to', 'round', 'min-time', 'max-time'])(
	'refuses the unused ARC-72 filter %s',
	(key) => {
		expect(validate(arc72 + `&${key}=1`)).toEqual({ error: `Unknown parameter: ${key}` });
	}
);
it.each([
	['action=get_online_account_count', { action: 'get_online_account_count', params: {} }],
	['', { action: 'get_online_account_count', params: {} }],
	[
		'action=get_tx_counts&p_period=week&p_n=60',
		{ action: 'get_tx_counts', params: { p_period: 'week', p_n: 60 } }
	],
	[
		`action=get_account_transactions_multi&from_addresses={${A},${A}}&to_address=${A}`,
		{
			action: 'get_account_transactions_multi',
			params: { from_addresses: [A, A], to_address: A }
		}
	]
])('keeps the existing action %s unchanged', (query, expected) => {
	expect(validate(query)).toEqual(expected);
});
it('requires a non-empty tokenIds parameter', () => {
	for (const value of [null, '', '   '])
		expect(validateTokenIdList(value)).toEqual({ error: 'tokenIds parameter is required' });
});
it('accepts comma-separated token ids with surrounding whitespace', () => {
	expect(validateTokenIdList('1, 2')).toEqual({ ids: [1, 2] });
	expect(validateTokenIdList(' 1 , 2 ')).toEqual({ ids: [1, 2] });
	expect(validateTokenIdList('0')).toEqual({ ids: [0] });
	expect(validateTokenIdList(` ${Number.MAX_SAFE_INTEGER} `)).toEqual({
		ids: [Number.MAX_SAFE_INTEGER]
	});
});
it.each(['abc', '1,abc', '12abc', '1,,2', '1, ', '-1', '1.5', '9007199254740992'])(
	'rejects invalid token id list %j',
	(value) => {
		expect(validateTokenIdList(value)).toEqual({
			error: 'tokenIds must be a comma-separated list of non-negative safe integers'
		});
	}
);
it('removes duplicate token ids keeping first-seen order', () => {
	expect(validateTokenIdList('3,1,3,2,1')).toEqual({ ids: [3, 1, 2] });
});
it('accepts exactly 100 unique token ids', () => {
	const ids = Array.from({ length: 100 }, (_, index) => index);
	expect(validateTokenIdList(ids.join(','))).toEqual({ ids });
});
it('rejects more than 100 unique token ids', () => {
	const ids = Array.from({ length: 101 }, (_, index) => index);
	expect(validateTokenIdList(ids.join(','))).toEqual({
		error: 'tokenIds must contain at most 100 ids'
	});
});
it('deduplicates before enforcing the 100 id limit', () => {
	const ids = Array.from({ length: 50 }, (_, index) => index);
	const entries = [...ids, ...ids, ids[0]];
	expect(entries).toHaveLength(101);
	expect(validateTokenIdList(entries.join(','))).toEqual({ ids });
});
it.each([null, ''])('treats %j as no token-info id filter', (value) => {
	expect(validateTokenInfoTokenId(value)).toEqual({ tokenId: null });
});
it('accepts VOI and any non-negative safe token-info id', () => {
	expect(validateTokenInfoTokenId('0')).toEqual({ tokenId: 0 });
	expect(validateTokenInfoTokenId('123')).toEqual({ tokenId: 123 });
	expect(validateTokenInfoTokenId(String(Number.MAX_SAFE_INTEGER))).toEqual({
		tokenId: Number.MAX_SAFE_INTEGER
	});
});
it.each(['abc', '-1', '1.5', '9007199254740992', ' 1', '1 ', '+1'])(
	'rejects invalid token-info id %j',
	(value) => {
		expect(validateTokenInfoTokenId(value)).toEqual({
			error: 'tokenId must be a non-negative safe integer'
		});
	}
);
it.each([null, 'null'])('treats %j as the default price-history', (value) => {
	expect(validateTradingPairId(value)).toEqual({ tradingPairId: null });
});
it('accepts a price-history id within the database integer range', () => {
	expect(validateTradingPairId('0')).toEqual({ tradingPairId: '0' });
	expect(validateTradingPairId('22')).toEqual({ tradingPairId: '22' });
	expect(validateTradingPairId('2147483647')).toEqual({ tradingPairId: '2147483647' });
});
it.each(['abc', '', '-1', '1.5', '2147483648', '9007199254740992', ' 1', '1 '])(
	'rejects invalid price-history id %j',
	(value) => {
		expect(validateTradingPairId(value)).toEqual({
			error: 'trading_pair_id must be an integer between 0 and 2147483647'
		});
	}
);
