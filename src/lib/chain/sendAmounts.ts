import type { Transaction } from 'algosdk';
import { decimalAmountPattern, decimalToBaseUnits } from './baseUnits';

export const MIN_TXN_FEE = 1000n; // Network minimum fee per transaction, base units.
export const BASE_MIN_BALANCE = 100000n; // Protocol minimum balance of a plain account, base units.

/** Base units a native sender can spend across `txnCount` payments: balance minus the account's
 * minimum balance minus one fee per payment, floored at zero. */
export function spendableNative(
	balance: bigint,
	minBalance: bigint,
	feePerTxn: bigint,
	txnCount: number
): bigint {
	if (
		!Number.isInteger(txnCount) ||
		txnCount < 0 ||
		balance < 0n ||
		minBalance < 0n ||
		feePerTxn < 0n
	) {
		return 0n;
	}
	const spendable = balance - minBalance - feePerTxn * BigInt(txnCount);
	return spendable > 0n ? spendable : 0n;
}

/** Base units of VOI the groups take from `sender`: its fees plus its payments. */
export function senderCost(groups: Transaction[][], sender: string): bigint {
	return groups
		.flat()
		.filter((txn) => txn.sender.toString() === sender)
		.reduce((sum, txn) => sum + txn.fee + (txn.payment?.amount ?? 0n), 0n);
}

/** Format non-negative base units without rounding or exponent notation. */
export function baseUnitsToDecimal(units: bigint, decimals: number): string {
	if (!Number.isInteger(decimals) || decimals < 0) {
		throw new Error('Invalid amount: decimals must be a non-negative integer');
	}
	if (units < 0n) throw new Error('Invalid amount: units must be non-negative');
	if (decimals === 0) return units.toString();
	const digits = units.toString().padStart(decimals + 1, '0');
	const whole = digits.slice(0, -decimals);
	const fraction = digits.slice(-decimals).replace(/0+$/, '');
	return fraction ? `${whole}.${fraction}` : whole;
}

/** Classify imported columns independently of amount validation. */
export function isNumericCell(value: string): boolean {
	return value.trim() !== '' && Number.isFinite(Number(value));
}

export function fractionDigits(value: string): number {
	return value.trim().split('.')[1]?.length ?? 0;
}

/** The amount rounded down to the token's decimals, or null when no digit but zeros would be cut.
 * Blank and invalid amounts are null too; other checks refuse those. */
export function roundDownIfCut(value: string, decimals: number): string | null {
	try {
		const digits = Math.max(decimals, fractionDigits(value));
		const rounded = baseUnitsToDecimal(decimalToBaseUnits(value, decimals), decimals);
		return decimalToBaseUnits(rounded, digits) === decimalToBaseUnits(value, digits)
			? null
			: rounded;
	} catch {
		return null;
	}
}

export function getDecimalsError(count: number, symbol: string): string | null {
	if (count === 0) return null;
	return `${count} ${count === 1 ? 'amount has' : 'amounts have'} more decimal places than ${symbol} allows.`;
}

/** Combine duplicate amounts with every digit; blank or invalid rows count as zero. */
export function combineAmounts(a: string, b: string, method: 'sum' | 'max' | 'min'): string {
	const decimals = Math.max(fractionDigits(a), fractionDigits(b));
	const units = [a, b].map((value) => {
		try {
			return decimalToBaseUnits(value, decimals);
		} catch {
			return 0n;
		}
	});
	const [left, right] = units;
	const result =
		method === 'sum'
			? left + right
			: method === 'max'
				? left > right
					? left
					: right
				: left < right
					? left
					: right;
	return result === 0n ? '' : baseUnitsToDecimal(result, decimals);
}

export function getSplitError(
	distributionFitsBalance: boolean,
	evenShare: string | null,
	count: number
): string | null {
	if (!distributionFitsBalance) return 'Insufficient balance for either distribution method';
	return evenShare === null ? `Amount is too small to split across ${count} recipients` : null;
}

/** Check positivity in the typed decimal, before any token-precision truncation. */
export function isDecimalAmount(value: string): boolean {
	const trimmed = value.trim();
	return decimalAmountPattern.test(trimmed) && /[1-9]/.test(trimmed);
}

export function splitEvenly(total: string, count: number, decimals: number): string | null {
	if (!Number.isInteger(count) || count < 1) return null;
	try {
		const share = decimalToBaseUnits(total, decimals) / BigInt(count);
		return share > 0n ? baseUnitsToDecimal(share, decimals) : null;
	} catch {
		return null;
	}
}

export function fitsBalance(
	amountEach: string,
	count: number,
	decimals: number,
	balance: bigint
): boolean {
	if (!Number.isInteger(count) || count < 0) return false;
	try {
		const amount = decimalToBaseUnits(amountEach, decimals);
		return amount > 0n && amount * BigInt(count) <= balance;
	} catch {
		return false;
	}
}

export function multiplyDecimal(value: string, factor: number, decimals: number): string | null {
	if (!Number.isInteger(factor) || factor < 0) return null;
	try {
		return baseUnitsToDecimal(decimalToBaseUnits(value, decimals) * BigInt(factor), decimals);
	} catch {
		return null;
	}
}
