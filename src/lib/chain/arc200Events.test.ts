import { createHash } from 'node:crypto';
import { ABIType } from 'algosdk';
import { describe, expect, it } from 'vitest';
import {
	EventType,
	TRANSFER_SELECTOR,
	APPROVAL_SELECTOR,
	NOMADEX_DEPOSIT_SELECTOR,
	NOMADEX_WITHDRAW_SELECTOR,
	NOMADEX_SWAP_SELECTOR,
	HUMBLE_DEPOSIT_SELECTOR,
	HUMBLE_WITHDRAW_SELECTOR,
	HUMBLE_SWAP_SELECTOR,
	DEPOSIT_SELECTORS,
	WITHDRAW_SELECTORS,
	decodeBase64Log,
	identifyEventType,
	isDepositOrWithdrawEvent,
	decodeDepositEvent,
	decodeWithdrawEvent
} from './arc200Events';
import dexLogs from './fixtures/dexLogs.json';

const address = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
function log(selector: string, layout: string, values: Parameters<ABIType['encode']>[0]) {
	return Buffer.concat([Buffer.from(selector, 'hex'), ABIType.from(layout).encode(values)]);
}
const neither = { isDeposit: false, isWithdraw: false };

describe('ARC200 event decoding', () => {
	it.each([
		[TRANSFER_SELECTOR, 'arc200_Transfer(address,address,uint256)'],
		[APPROVAL_SELECTOR, 'arc200_Approval(address,address,uint256)'],
		[NOMADEX_DEPOSIT_SELECTOR, 'Deposit(address,(uint256,uint256),uint256,(uint256,uint256))'],
		[NOMADEX_WITHDRAW_SELECTOR, 'Withdraw(address,uint256,(uint256,uint256),(uint256,uint256))'],
		[NOMADEX_SWAP_SELECTOR, 'Swap(address,(uint256,uint256),(uint256,uint256),(uint256,uint256))']
	])('matches selector %s to the ARC-28 hash of %s', (selector, signature) => {
		expect(selector).toBe(createHash('sha512-256').update(signature).digest('hex').slice(0, 8));
	});
	it('exports the two pool selectors for each liquidity event', () => {
		expect(DEPOSIT_SELECTORS).toEqual([NOMADEX_DEPOSIT_SELECTOR, HUMBLE_DEPOSIT_SELECTOR]);
		expect(WITHDRAW_SELECTORS).toEqual([NOMADEX_WITHDRAW_SELECTOR, HUMBLE_WITHDRAW_SELECTOR]);
	});
	it('identifies an ABI-encoded Transfer and decodes base64 unchanged', () => {
		const transfer = log(TRANSFER_SELECTOR, '(address,address,uint256)', [address, address, 123n]);
		expect(decodeBase64Log(transfer.toString('base64'))).toEqual(transfer);
		expect(identifyEventType(transfer)).toBe(EventType.TRANSFER);
		expect(isDepositOrWithdrawEvent(transfer)).toEqual({ isDeposit: false, isWithdraw: false });
	});

	it('decodes uint256 Deposit and Withdraw fields', () => {
		const deposit = log(
			NOMADEX_DEPOSIT_SELECTOR,
			'(address,(uint256,uint256),uint256,(uint256,uint256))',
			[address, [10n, 20n], 3n, [100n, 200n]]
		);
		const withdraw = log(
			NOMADEX_WITHDRAW_SELECTOR,
			'(address,uint256,(uint256,uint256),(uint256,uint256))',
			[address, 3n, [10n, 20n], [100n, 200n]]
		);
		expect(decodeDepositEvent(deposit)).toEqual({
			sender: '0x' + '00'.repeat(32),
			inAmts: [10n, 20n],
			outLpt: 3n,
			poolBals: [100n, 200n]
		});
		expect(decodeWithdrawEvent(withdraw)).toEqual({
			sender: '0x' + '00'.repeat(32),
			inLpt: 3n,
			outAmts: [10n, 20n],
			poolBals: [100n, 200n]
		});
		expect(identifyEventType(deposit)).toBe(EventType.DEPOSIT);
		expect(identifyEventType(withdraw)).toBe(EventType.WITHDRAW);
		expect(isDepositOrWithdrawEvent(deposit)).toEqual({ isDeposit: true, isWithdraw: false });
		expect(isDepositOrWithdrawEvent(withdraw)).toEqual({ isDeposit: false, isWithdraw: true });
	});

	it.each([
		['nomadexDeposit', '3d013e7d', [700000000n, 8883000n], 78854930n, [700278900n, 8883000n]],
		['humbleDeposit', '192a776c', [16000n, 1000000n], 126491n, [16000n, 1000000n]]
	] as const)('decodes %s amounts', (fixture, selector, inAmts, outLpt, poolBals) => {
		const logs = dexLogs[fixture].map(decodeBase64Log);
		const deposit = logs.find((log) => log.subarray(0, 4).toString('hex') === selector)!;
		expect(identifyEventType(deposit)).toBe(EventType.DEPOSIT);
		expect(isDepositOrWithdrawEvent(deposit)).toEqual({ isDeposit: true, isWithdraw: false });
		expect(decodeDepositEvent(deposit)).toEqual({
			sender: '0x' + '00'.repeat(32),
			inAmts,
			outLpt,
			poolBals
		});
		const transfer = logs.find((log) => log.subarray(0, 4).toString('hex') === '7983c35c')!;
		expect(BigInt('0x' + transfer.subarray(68, 100).toString('hex'))).toBe(outLpt);
	});
	it.each([
		[
			'nomadexWithdraw',
			'a68e655c',
			346425689n,
			[4311324580n, 28428895n],
			[26474666898n, 174574084n]
		],
		['humbleWithdraw', 'e7a3e1f5', 234085n, [32869n, 1682536n], [18966787n, 970883216n]]
	] as const)('decodes %s amounts', (fixture, selector, inLpt, outAmts, poolBals) => {
		const logs = dexLogs[fixture].map(decodeBase64Log);
		const withdraw = logs.find((log) => log.subarray(0, 4).toString('hex') === selector)!;
		expect(identifyEventType(withdraw)).toBe(EventType.WITHDRAW);
		expect(isDepositOrWithdrawEvent(withdraw)).toEqual({ isDeposit: false, isWithdraw: true });
		expect(decodeWithdrawEvent(withdraw)).toEqual({
			sender: '0x' + '00'.repeat(32),
			inLpt,
			outAmts,
			poolBals
		});
		const transfer = logs.find((log) => log.subarray(0, 4).toString('hex') === '7983c35c')!;
		expect(BigInt('0x' + transfer.subarray(68, 100).toString('hex'))).toBe(inLpt);
	});
	const eventTypes: Record<string, string> = {
		'7983c35c': EventType.TRANSFER,
		'3d013e7d': EventType.DEPOSIT,
		'192a776c': EventType.DEPOSIT,
		a68e655c: EventType.WITHDRAW,
		e7a3e1f5: EventType.WITHDRAW,
		'7048d0ea': EventType.SWAP,
		'1f6ebc4f': EventType.SWAP
	};
	for (const [fixture, logs] of Object.entries(dexLogs)) {
		it.each(logs.map((encoded, index) => [index, encoded] as const))(
			`classifies ${fixture} log %i by its selector`,
			(_index, encoded) => {
				const decoded = decodeBase64Log(encoded);
				const expected = eventTypes[decoded.subarray(0, 4).toString('hex')] ?? null;
				expect(identifyEventType(decoded)).toBe(expected);
				expect(isDepositOrWithdrawEvent(decoded)).toEqual({
					isDeposit: expected === EventType.DEPOSIT,
					isWithdraw: expected === EventType.WITHDRAW
				});
			}
		);
	}
	it.each([
		['ARC-4 return', '151f7c75', 200],
		['unknown event', 'deadbeef', 228],
		['unknown transfer-sized log', 'deadbeef', 100],
		...['79f88824', '8c5be1e5', 'c42079f9', '73d468a3', '9b1bfa7f', '2c3e5eff'].map(
			(selector) => ['obsolete selector', selector, 228] as const
		)
	] as const)('ignores %s (%s) with non-zero words', (_name, selector, length) => {
		const unknown = Buffer.alloc(length, 1);
		Buffer.from(selector, 'hex').copy(unknown);
		expect(identifyEventType(unknown)).toBeNull();
		expect(isDepositOrWithdrawEvent(unknown)).toEqual(neither);
	});
	it.each([
		[TRANSFER_SELECTOR, EventType.TRANSFER],
		[APPROVAL_SELECTOR, EventType.APPROVAL],
		[NOMADEX_SWAP_SELECTOR, EventType.SWAP],
		[HUMBLE_SWAP_SELECTOR, EventType.SWAP],
		[NOMADEX_DEPOSIT_SELECTOR, EventType.DEPOSIT],
		[HUMBLE_DEPOSIT_SELECTOR, EventType.DEPOSIT],
		[NOMADEX_WITHDRAW_SELECTOR, EventType.WITHDRAW],
		[HUMBLE_WITHDRAW_SELECTOR, EventType.WITHDRAW]
	])('labels selector-only log %s without decoding amounts', (selector, type) => {
		const short = Buffer.from(selector, 'hex');
		expect(identifyEventType(short)).toBe(type);
		expect(isDepositOrWithdrawEvent(short)).toEqual({
			isDeposit: type === EventType.DEPOSIT,
			isWithdraw: type === EventType.WITHDRAW
		});
		expect(decodeDepositEvent(short)).toBeNull();
		expect(decodeWithdrawEvent(short)).toBeNull();
	});
	it('returns null or false for a short log', () => {
		const short = Buffer.from([1, 2, 3]);
		expect(identifyEventType(short)).toBeNull();
		expect(isDepositOrWithdrawEvent(short)).toEqual(neither);
		expect(decodeDepositEvent(short)).toBeNull();
		expect(decodeWithdrawEvent(short)).toBeNull();
	});
});
