// Event types for decoding
export const EventType = {
	TRANSFER: 'arc200_Transfer',
	APPROVAL: 'arc200_Approval',
	SWAP: 'Swap',
	DEPOSIT: 'Deposit',
	WITHDRAW: 'Withdraw'
} as const;

export type EventTypeValue = (typeof EventType)[keyof typeof EventType];

// Function to decode base64 logs
export function decodeBase64Log(log: string): Buffer {
	return Buffer.from(log, 'base64');
}

// arc200_Transfer(address,address,uint256)
export const TRANSFER_SELECTOR = '7983c35c';
// arc200_Approval(address,address,uint256)
export const APPROVAL_SELECTOR = '1969f865';
// Deposit(address,(uint256,uint256),uint256,(uint256,uint256))
export const NOMADEX_DEPOSIT_SELECTOR = '3d013e7d';
// Withdraw(address,uint256,(uint256,uint256),(uint256,uint256))
export const NOMADEX_WITHDRAW_SELECTOR = 'a68e655c';
// Swap(address,(uint256,uint256),(uint256,uint256),(uint256,uint256))
export const NOMADEX_SWAP_SELECTOR = '7048d0ea';
// Humble pool event, 196-byte Deposit layout decoded below.
export const HUMBLE_DEPOSIT_SELECTOR = '192a776c';
// Humble pool event, 196-byte Withdraw layout decoded below.
export const HUMBLE_WITHDRAW_SELECTOR = 'e7a3e1f5';
// Humble pool Swap event, 228-byte layout.
export const HUMBLE_SWAP_SELECTOR = '1f6ebc4f';

export const DEPOSIT_SELECTORS: readonly string[] = [
	NOMADEX_DEPOSIT_SELECTOR,
	HUMBLE_DEPOSIT_SELECTOR
];
export const WITHDRAW_SELECTORS: readonly string[] = [
	NOMADEX_WITHDRAW_SELECTOR,
	HUMBLE_WITHDRAW_SELECTOR
];

export function identifyEventType(log: Buffer): EventTypeValue | null {
	if (log.length < 4) return null;
	const selector = log.subarray(0, 4).toString('hex');
	if (selector === TRANSFER_SELECTOR) return EventType.TRANSFER;
	if (selector === APPROVAL_SELECTOR) return EventType.APPROVAL;
	if (selector === NOMADEX_SWAP_SELECTOR || selector === HUMBLE_SWAP_SELECTOR)
		return EventType.SWAP;
	if (DEPOSIT_SELECTORS.includes(selector)) return EventType.DEPOSIT;
	if (WITHDRAW_SELECTORS.includes(selector)) return EventType.WITHDRAW;
	return null;
}

export function isDepositOrWithdrawEvent(log: Buffer): { isDeposit: boolean; isWithdraw: boolean } {
	if (log.length < 4) return { isDeposit: false, isWithdraw: false };
	const selector = log.subarray(0, 4).toString('hex');
	return {
		isDeposit: DEPOSIT_SELECTORS.includes(selector),
		isWithdraw: WITHDRAW_SELECTORS.includes(selector)
	};
}

// Function to decode a Deposit event
export function decodeDepositEvent(log: Buffer): {
	sender: string;
	inAmts: [bigint, bigint];
	outLpt: bigint;
	poolBals: [bigint, bigint];
} | null {
	try {
		// Check if the log is long enough to contain all the required data
		if (log.length < 196) {
			return null;
		}

		// Skip the first 4 bytes (event selector)
		// Sender address (32 bytes)
		const sender = '0x' + log.slice(4, 36).toString('hex');

		// Helper function to safely convert hex to BigInt
		const safeHexToBigInt = (hex: string): bigint => {
			if (!hex || hex === '0x' || hex === '') {
				return 0n;
			}
			try {
				return BigInt(`0x${hex}`);
			} catch {
				return 0n;
			}
		};

		// inAmts (two uint256 values)
		const inAmt1Hex = log.slice(36, 68).toString('hex');
		const inAmt1 = safeHexToBigInt(inAmt1Hex);

		const inAmt2Hex = log.slice(68, 100).toString('hex');
		const inAmt2 = safeHexToBigInt(inAmt2Hex);

		// outLpt (uint256)
		const outLptHex = log.slice(100, 132).toString('hex');
		const outLpt = safeHexToBigInt(outLptHex);

		// poolBals (two uint256 values)
		const poolBal1Hex = log.slice(132, 164).toString('hex');
		const poolBal1 = safeHexToBigInt(poolBal1Hex);

		const poolBal2Hex = log.slice(164, 196).toString('hex');
		const poolBal2 = safeHexToBigInt(poolBal2Hex);

		return {
			sender,
			inAmts: [inAmt1, inAmt2],
			outLpt,
			poolBals: [poolBal1, poolBal2]
		};
	} catch (error) {
		console.error('Error decoding Deposit event:', error);
		return null;
	}
}

// Function to decode a Withdraw event
export function decodeWithdrawEvent(log: Buffer): {
	sender: string;
	inLpt: bigint;
	outAmts: [bigint, bigint];
	poolBals: [bigint, bigint];
} | null {
	try {
		// Check if the log is long enough to contain all the required data
		if (log.length < 196) {
			return null;
		}

		// Skip the first 4 bytes (event selector)
		// Sender address (32 bytes)
		const sender = '0x' + log.slice(4, 36).toString('hex');

		// Helper function to safely convert hex to BigInt
		const safeHexToBigInt = (hex: string): bigint => {
			if (!hex || hex === '0x' || hex === '') {
				return 0n;
			}
			try {
				return BigInt(`0x${hex}`);
			} catch {
				return 0n;
			}
		};

		// inLpt (uint256)
		const inLptHex = log.slice(36, 68).toString('hex');
		const inLpt = safeHexToBigInt(inLptHex);

		// outAmts (two uint256 values)
		const outAmt1Hex = log.slice(68, 100).toString('hex');
		const outAmt1 = safeHexToBigInt(outAmt1Hex);

		const outAmt2Hex = log.slice(100, 132).toString('hex');
		const outAmt2 = safeHexToBigInt(outAmt2Hex);

		// poolBals (two uint256 values)
		const poolBal1Hex = log.slice(132, 164).toString('hex');
		const poolBal1 = safeHexToBigInt(poolBal1Hex);

		const poolBal2Hex = log.slice(164, 196).toString('hex');
		const poolBal2 = safeHexToBigInt(poolBal2Hex);

		return {
			sender,
			inLpt,
			outAmts: [outAmt1, outAmt2],
			poolBals: [poolBal1, poolBal2]
		};
	} catch (error) {
		console.error('Error decoding Withdraw event:', error);
		return null;
	}
}
