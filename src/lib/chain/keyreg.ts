import * as algosdk from 'algosdk';
import { FALLBACK_BLOCK_TIME } from '$lib/chain/blockTime';
import {
	dropKeyregLock,
	KEYREG_LOCKED_MESSAGE,
	loadKeyregLocks,
	lockKeyreg,
	type KeyregAction
} from '$lib/chain/keyregLock';
import { sendAndConfirm, type Outcome, type SendDependencies } from '$lib/chain/sendAndConfirm';

// Keyreg input parsing and plain-account keyreg construction (TASK-67).
// Accepts `goal account partkeyinfo` output or an ARC-90 keyreg URI, as emitted by
// vnode and Voi Swarm's show-partkey-qr:
//   voi://net:<genesis-id>/<address>?type=keyreg&votekey=..&selkey=..[&sprfkey=..]
//     &votefst=<n>&votelst=<n>&votekd=<n>[&fee=<n>]

export interface ParsedKeys {
	parentAddress: string;
	firstRound: number;
	lastRound: number;
	keyDilution: number;
	selectionKey: string;
	votingKey: string;
	stateProofKey: string;
}

export type KeyregParseResult =
	| { ok: true; keys: ParsedKeys; fee: number | null }
	| { ok: false; error: string };

export const SITE_GENESIS_ID = 'voimain-v1.0';
export const MIN_KEYREG_FEE = 1000;
// Consensus v40 go-online fee that marks the account incentive-eligible (2 VOI).
export const INCENTIVE_KEYREG_FEE = 2_000_000;

const SITE_NETWORK = `Voi MainNet only (voi://net:${SITE_GENESIS_ID}/)`;
const KEY_PARAMS = ['votekey', 'selkey', 'sprfkey', 'votefst', 'votelst', 'votekd'] as const;
// ARC-90 keyreg params. Its catch-all `otherparam` carries no defined meaning, so anything
// else is rejected; note/xnote are defined but not carried by this site (TASK-67 r2).
const ARC90_KEYREG_PARAMS = new Set(['type', ...KEY_PARAMS, 'note', 'xnote', 'fee']);

export function parseKeyregInput(text: string, opts: { account?: string } = {}): KeyregParseResult {
	const input = text.trim();
	if (isKeyregUri(input)) return parseKeyregUri(input, opts.account);
	const keys = parsePartkeyinfo(input);
	return keys
		? { ok: true, keys, fee: null }
		: { ok: false, error: 'Invalid clipboard content format' };
}

export function isKeyregUri(text: string): boolean {
	return /^(voi|algorand):\/\//i.test(text.trim());
}

// Submit-time re-check (TASK-67 r3): a URI paste is checked against one account; refuse to
// register if the account the keyreg would now be sent from is a different one.
export function keyregSubmitError(
	checkedAccount: string | null,
	currentAccount: string
): string | null {
	if (checkedAccount === null || checkedAccount === currentAccount) return null;
	return `The pasted keyreg URI was for ${shortAddress(checkedAccount)}, but this registration is for ${shortAddress(currentAccount)}. Paste the keys for this account again.`;
}

function parsePartkeyinfo(text: string): ParsedKeys | null {
	try {
		const lines = text.split('\n');
		const result: ParsedKeys = {
			parentAddress: '',
			firstRound: 0,
			lastRound: 0,
			keyDilution: 0,
			selectionKey: '',
			votingKey: '',
			stateProofKey: ''
		};

		for (const line of lines) {
			if (line.includes('Parent address:')) {
				result.parentAddress = line.split(':')[1].trim();
			} else if (line.includes('First round:')) {
				result.firstRound = parseInt(line.split(':')[1].trim());
			} else if (line.includes('Last round:')) {
				result.lastRound = parseInt(line.split(':')[1].trim());
			} else if (line.includes('Key dilution:')) {
				result.keyDilution = parseInt(line.split(':')[1].trim());
			} else if (line.includes('Selection key:')) {
				result.selectionKey = line.split(':')[1].trim();
			} else if (line.includes('Voting key:')) {
				result.votingKey = line.split(':')[1].trim();
			} else if (line.includes('State proof key:')) {
				result.stateProofKey = line.split(':')[1].trim();
			}
		}

		// Validate that we have all required fields
		if (
			!result.firstRound ||
			!result.lastRound ||
			!result.keyDilution ||
			!result.selectionKey ||
			!result.votingKey ||
			!result.stateProofKey
		) {
			throw new Error('Missing required fields in clipboard content');
		}

		return result;
	} catch (err) {
		console.error('Error parsing clipboard content:', err);
		return null;
	}
}

function fail(error: string): KeyregParseResult {
	return { ok: false, error };
}

function parseKeyregUri(input: string, account?: string): KeyregParseResult {
	const [, scheme, rest] = input.match(/^(voi|algorand):\/\/(.*)$/is) ?? [];
	const network = rest.match(/^net:([^/?]*)\//i);
	const label = network ? network[1] : null;
	if (scheme.toLowerCase() !== 'voi' || label !== SITE_GENESIS_ID) {
		const found =
			label !== null
				? `the ${label} network`
				: scheme.toLowerCase() === 'algorand'
					? 'Algorand MainNet'
					: 'an unnamed network';
		return fail(`This keyreg URI is for ${found}; this site registers keys on ${SITE_NETWORK}.`);
	}

	const afterNetwork = rest.slice(network![0].length);
	const queryAt = afterNetwork.indexOf('?');
	const address = queryAt === -1 ? afterNetwork : afterNetwork.slice(0, queryAt);
	const query = new URLSearchParams(queryAt === -1 ? '' : afterNetwork.slice(queryAt + 1));

	const type = query.get('type');
	if (type !== 'keyreg') {
		return fail(`The URI's type must be "keyreg" (found ${type ? `"${type}"` : 'none'}).`);
	}
	const seen = new Set<string>();
	for (const name of query.keys()) {
		if (seen.has(name)) return fail(`The URI repeats the ${name} parameter.`);
		seen.add(name);
		if (!ARC90_KEYREG_PARAMS.has(name)) return fail(`The URI has an unknown parameter: ${name}.`);
	}
	if (query.has('note') || query.has('xnote')) {
		return fail('Keyreg URIs with a note (note or xnote) are not supported here.');
	}
	if (!algosdk.isValidAddress(address)) {
		return fail('The URI does not contain a valid Voi address.');
	}
	if (account !== undefined && address !== account) {
		return fail(
			`This URI's keys are for a different account (${shortAddress(address)}), not the account being registered (${shortAddress(account)}).`
		);
	}
	if (KEY_PARAMS.every((name) => !query.has(name))) {
		return fail(
			'This is a go-offline keyreg URI. To take the account offline, use the Go Offline button.'
		);
	}
	for (const name of ['votekey', 'selkey', 'votefst', 'votelst', 'votekd']) {
		if (!query.has(name)) return fail(`The URI is missing ${name}.`);
	}
	if (!query.has('sprfkey')) {
		return fail('This key has no state proof key (sprfkey); registration requires one.');
	}

	const votingKey = base64UrlKey(query.get('votekey')!, 32);
	if (votingKey === null) return fail('votekey must be 32 bytes of base64url.');
	const selectionKey = base64UrlKey(query.get('selkey')!, 32);
	if (selectionKey === null) return fail('selkey must be 32 bytes of base64url.');
	const stateProofKey = base64UrlKey(query.get('sprfkey')!, 64);
	if (stateProofKey === null) return fail('sprfkey must be 64 bytes of base64url.');

	const rounds: Record<string, number> = {};
	for (const name of ['votefst', 'votelst', 'votekd']) {
		const value = wholeNumber(query.get(name)!);
		if (value === null) return fail(`${name} must be a whole number.`);
		rounds[name] = value;
	}
	if (rounds.votelst < rounds.votefst) {
		return fail(`votelst (${rounds.votelst}) is before votefst (${rounds.votefst}).`);
	}
	if (rounds.votekd === 0) return fail('votekd must be greater than 0.');

	let fee: number | null = null;
	if (query.has('fee')) {
		fee = wholeNumber(query.get('fee')!);
		if (fee === null || fee < MIN_KEYREG_FEE || fee > INCENTIVE_KEYREG_FEE) {
			return fail(
				`fee must be a whole number from ${MIN_KEYREG_FEE} to ${INCENTIVE_KEYREG_FEE} microVOI.`
			);
		}
	}

	return {
		ok: true,
		keys: {
			parentAddress: address,
			firstRound: rounds.votefst,
			lastRound: rounds.votelst,
			keyDilution: rounds.votekd,
			selectionKey,
			votingKey,
			stateProofKey
		},
		fee
	};
}

function shortAddress(address: string): string {
	return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

function wholeNumber(value: string): number | null {
	if (!/^\d+$/.test(value)) return null;
	const n = Number(value);
	return Number.isSafeInteger(n) ? n : null;
}

// Unpadded base64url -> the padded standard base64 that partkeyinfo prints, or null
// unless it decodes canonically to exactly `bytes` bytes.
function base64UrlKey(value: string, bytes: number): string | null {
	if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
	const standard = value.replace(/-/g, '+').replace(/_/g, '/');
	const padded = standard.padEnd(Math.ceil(standard.length / 4) * 4, '=');
	const decoded = Buffer.from(padded, 'base64');
	if (decoded.length !== bytes || decoded.toString('base64') !== padded) return null;
	return padded;
}

// Keys ending sooner than this (at the fallback block time) make a 2 VOI re-registration a poor deal.
export const EXPIRING_SOON_SECONDS = 30 * 24 * 60 * 60;

// Keys must outlast the current round by more than this (about 47 minutes at the fallback block
// time), so the keyreg is still valid after signing and confirmation.
export const ONCHAIN_KEYREG_MIN_ROUNDS_LEFT = 1000;

type Whole = number | bigint;

// The fields of algod's account record the on-chain offer reads.
export interface OnChainAccount {
	status?: string;
	incentiveEligible?: boolean;
	amount?: Whole;
	round?: Whole;
	participation?: {
		voteParticipationKey?: Uint8Array;
		selectionParticipationKey?: Uint8Array;
		stateProofKey?: Uint8Array;
		voteFirstValid?: Whole;
		voteLastValid?: Whole;
		voteKeyDilution?: Whole;
	};
}

export type OnChainKeyregOffer =
	| { kind: 'none' }
	| {
			kind: 'offer';
			keys: ParsedKeys;
			roundsLeft: number;
			expiringSoon: boolean;
			// Eligibility persists, but real-time block rewards are paid only inside the range.
			balanceInRange: boolean;
	  };

const NO_OFFER: OnChainKeyregOffer = { kind: 'none' };

// An account online without the go-online fee can become incentive eligible by re-registering the
// keys already on chain with the 2 VOI fee: the same keys keep it online with no gap. No offer for
// an account that is offline, already eligible, or has keys that are incomplete, out of range,
// registered ahead (valid only after the next round) or ending within
// ONCHAIN_KEYREG_MIN_ROUNDS_LEFT rounds, nor for a staking contract not known to pay the fee (including while that is checked).
// balanceRange: the block reward balance range in microVOI, passed in because the rewards
// constants import this module. An unknown balance is not marked out of range.
export function onChainKeyregOffer(
	address: string,
	account: OnChainAccount,
	opts: {
		isStakingContract: boolean;
		contractIncentive: ContractIncentive;
		balanceRange: { min: number; max: number };
	}
): OnChainKeyregOffer {
	if (opts.isStakingContract && opts.contractIncentive !== 'capable') return NO_OFFER;
	if (account.status !== 'Online' || account.incentiveEligible === true) return NO_OFFER;
	const part = account.participation;
	if (!part) return NO_OFFER;
	const votingKey = keyBase64(part.voteParticipationKey, 32);
	const selectionKey = keyBase64(part.selectionParticipationKey, 32);
	const stateProofKey = keyBase64(part.stateProofKey, 64);
	if (votingKey === null || selectionKey === null || stateProofKey === null) return NO_OFFER;
	const round = safeWhole(account.round);
	const firstRound = safeWhole(part.voteFirstValid);
	const lastRound = safeWhole(part.voteLastValid);
	const keyDilution = safeWhole(part.voteKeyDilution);
	if (round === null || firstRound === null || lastRound === null || keyDilution === null) {
		return NO_OFFER;
	}
	if (keyDilution === 0 || lastRound < firstRound || firstRound > round + 1) return NO_OFFER;
	if (lastRound <= round + ONCHAIN_KEYREG_MIN_ROUNDS_LEFT) return NO_OFFER;
	const roundsLeft = lastRound - round;
	return {
		kind: 'offer',
		keys: {
			parentAddress: address,
			firstRound,
			lastRound,
			keyDilution,
			selectionKey,
			votingKey,
			stateProofKey
		},
		roundsLeft,
		expiringSoon: roundsLeft * FALLBACK_BLOCK_TIME < EXPIRING_SOON_SECONDS,
		balanceInRange:
			account.amount === undefined ||
			(BigInt(account.amount) >= BigInt(opts.balanceRange.min) &&
				BigInt(account.amount) <= BigInt(opts.balanceRange.max))
	};
}

function safeWhole(value: Whole | undefined): number | null {
	if (value === undefined) return null;
	const n = Number(value);
	return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

// Raw key bytes -> the padded standard base64 partkeyinfo prints, or null unless exactly `bytes`.
function keyBase64(key: Uint8Array | undefined, bytes: number): string | null {
	if (!key || key.length !== bytes) return null;
	return Buffer.from(key).toString('base64');
}

type KeyregParams = Omit<algosdk.SuggestedParams, 'minFee'> & { minFee?: number | bigint };

type OnlineKeyreg = Pick<
	ParsedKeys,
	'firstRound' | 'lastRound' | 'keyDilution' | 'selectionKey' | 'votingKey' | 'stateProofKey'
> & { offline?: false; fee?: number | null };

export type WalletKeyregInput = { params: KeyregParams; sender: string } & (
	| { offline: true }
	| OnlineKeyreg
);

// The account a keyreg registers: a staking contract's participate call makes the contract's
// application account the keyreg sender; otherwise it is the wallet itself.
export function keyregAccount(opts: {
	walletAddress: string;
	parentWalletAddress: string | null;
	contractId: number | null;
}): string {
	if (opts.parentWalletAddress !== null && opts.contractId !== null) {
		return algosdk.getApplicationAddress(Number(opts.contractId)).toString();
	}
	return opts.walletAddress;
}

// The incentive opt-in (TASK-68): a pasted URI asking for the go-online fee pre-selects it,
// unless the account cannot pay it: a staking contract whose program is not known to be
// incentive capable (see INCENTIVE_CAPABLE_PROGRAM_HASHES).
export function incentiveFromUri(fee: number | null, accountCannotPay: boolean): boolean {
	return !accountCannotPay && fee !== null && fee >= INCENTIVE_KEYREG_FEE;
}

// sha256 (lowercase hex of the raw approval program bytes) of staking contract programs whose
// participate method asserts the preceding payment is at least the minimum fee and uses that
// payment's amount as the inner keyreg's Fee, so a 2 VOI payment makes the contract account
// incentive eligible. Older programs may accept the overpayment yet still register at the minimum
// fee, losing the 2 VOI, so a program not listed here fails closed.
export const INCENTIVE_CAPABLE_PROGRAM_HASHES: ReadonlySet<string> = new Set([
	// App 37575 after its upgrade.
	'efbc30f6299ec52ef82437c3403557f3a0b8b386b021d6fe0f29835d3326b439'
]);

export async function programHash(program: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(program));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function isIncentiveCapableProgram(hash: string | null): boolean {
	return hash !== null && INCENTIVE_CAPABLE_PROGRAM_HASHES.has(hash);
}

// Whether a staking contract can pay the go-online fee: 'checking' until the program is read,
// then 'capable' only for an allowlisted program. 'unverified' (the read failed or returned no
// program) fails closed exactly like 'incapable'.
export type ContractIncentive = 'checking' | 'capable' | 'incapable' | 'unverified';

// Reads the contract's approval program and classifies it. Never throws: any failure is
// 'unverified', so callers can never treat an unread program as capable.
export async function contractIncentiveOf(
	readProgram: () => Promise<Uint8Array | undefined | null>
): Promise<'capable' | 'incapable' | 'unverified'> {
	try {
		const program = await readProgram();
		if (!program || program.length === 0) {
			console.error('Error checking staking contract program: no approval program');
			return 'unverified';
		}
		return isIncentiveCapableProgram(await programHash(program)) ? 'capable' : 'incapable';
	} catch (err) {
		console.error('Error checking staking contract program:', err);
		return 'unverified';
	}
}

// The payment that precedes participate; a capable contract uses it as the inner keyreg fee.
export function participatePayment(payIncentiveFee: boolean, contractCanPay: boolean): number {
	return payIncentiveFee && contractCanPay ? INCENTIVE_KEYREG_FEE : MIN_KEYREG_FEE;
}

// Outer fees of the participate group as ulujs (arccjs CONTRACT.custom) builds it: the extra
// txn's `payment` becomes a payment to the contract with a flat 1000 fee, followed by the
// participate app call at ci.setFee(1000). No other txns are expected (the code signs txns[1]
// as the app call).
const PARTICIPATE_GROUP_FEES = 2 * MIN_KEYREG_FEE;

// What the wallet pays for a staking contract keyreg, in microVOI: the payment plus the group fees.
export function contractKeyregCost(payment: number): number {
	return payment + PARTICIPATE_GROUP_FEES;
}

// microVOI as exact VOI, trailing zeros trimmed: 2_002_000 -> "2.002".
export function formatMicroVoi(micro: bigint | number): string {
	const value = BigInt(micro);
	const abs = value < 0n ? -value : value;
	const fraction = (abs % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
	return `${value < 0n ? '-' : ''}${abs / 1_000_000n}${fraction ? `.${fraction}` : ''}`;
}

export interface SignerShortfall {
	needed: bigint;
	have: bigint;
	cost: bigint;
	minBalance: bigint;
	shortfall: bigint;
}

// What the signing account lacks to pay `cost` and keep its minimum balance (algod rejects a
// transaction that leaves the sender below it), or null when it holds enough.
export function signerShortfall(
	funds: { amount: number | bigint; minBalance: number | bigint },
	cost: number | bigint
): SignerShortfall | null {
	const have = BigInt(funds.amount);
	const minBalance = BigInt(funds.minBalance);
	const total = BigInt(cost);
	const needed = total + minBalance;
	if (have >= needed) return null;
	return { needed, have, cost: total, minBalance, shortfall: needed - have };
}

export function shortfallMessage(
	s: SignerShortfall,
	account: string,
	action: 'register' | 'offline'
): string {
	const purpose = action === 'offline' ? 'to go offline' : 'for this registration';
	return `The signing account (${shortAddress(account)}) needs ${formatMicroVoi(s.needed)} VOI ${purpose} (${formatMicroVoi(s.cost)} VOI for the transaction plus its ${formatMicroVoi(s.minBalance)} VOI minimum balance) but holds ${formatMicroVoi(s.have)} VOI. Add at least ${formatMicroVoi(s.shortfall)} VOI and try again. Nothing was sent.`;
}

// The base64 txns of the participate group from CONTRACT.custom: the payment, then the participate
// call the callers sign as txns[1]. A failed simulate comes back as { success: false, error } with no
// txns; that, or a group too short to hold the call, becomes a readable error. algod's own text is
// kept: an overspend there names the account that came up short, which after the signer's balance
// check is more likely the contract than the signer.
export function participateGroupTxns(result: unknown): string[] {
	const r = (typeof result === 'object' && result !== null ? result : {}) as {
		success?: unknown;
		txns?: unknown;
		error?: unknown;
	};
	if (
		r.success !== false &&
		Array.isArray(r.txns) &&
		r.txns.length >= 2 &&
		r.txns.every((txn) => typeof txn === 'string')
	) {
		return r.txns;
	}
	const cause =
		typeof r.error === 'string'
			? r.error
			: typeof (r.error as { message?: unknown } | null)?.message === 'string'
				? (r.error as { message: string }).message
				: '';
	throw new Error(
		cause
			? `Couldn't prepare the staking contract transaction, so nothing was sent: ${cause}`
			: "Couldn't prepare the staking contract transaction, so nothing was sent."
	);
}

// The fee the opt-in selects; null is the network minimum (see keyregFee).
export function incentiveKeyregFee(payIncentiveFee: boolean): number | null {
	return payIncentiveFee ? INCENTIVE_KEYREG_FEE : null;
}

// A pasted URI's fee never clears the opt-in, so a tick made before the paste can stay against a
// URI asking for less. Derived from the live tick, so whatever later clears the box clears the
// notice with it.
export function keptTickNotice(
	keptByPaste: boolean,
	payIncentiveFee: boolean,
	accountCannotPay: boolean
): string | null {
	return keptByPaste && payIncentiveFee && !accountCannotPay
		? 'This URI asks for less than the 2 VOI incentive fee. The 2 VOI incentive option is still selected: untick it to pay the normal fee.'
		: null;
}

// The flat fee a wallet keyreg carries: the URI fee, raised to the network minimum.
export function keyregFee(
	fee: number | null | undefined,
	minFee: number | bigint | undefined
): number {
	const min = minFee === undefined ? MIN_KEYREG_FEE : Number(minFee);
	return Math.max(fee ?? min, min);
}

// The protocol's MaxKeyregValidPeriod.
const MAX_KEYREG_ROUNDS = 256 * 65536 - 1;

// The node refuses these ranges before its pool sees them, in words sendAndConfirm can't take as
// proof of a refusal, so the registration would stay locked as unconfirmed until it expires.
function keyregRangeError(keys: OnlineKeyreg, lastValid: number | bigint): string | null {
	if (keys.firstRound > keys.lastRound)
		return 'The first round is after the last round, so nothing was sent. Check the rounds.';
	if (keys.firstRound > Number(lastValid) + 1)
		return 'These keys start too far in the future, so nothing was sent. Check the first round.';
	if (keys.lastRound - keys.firstRound > MAX_KEYREG_ROUNDS)
		return `Keys can cover at most ${MAX_KEYREG_ROUNDS.toLocaleString('en-US')} rounds, so nothing was sent. Check the rounds.`;
	if (keys.lastRound < 1 || keys.keyDilution < 1)
		return 'The last round and the key dilution must be above 0, so nothing was sent.';
	return null;
}

// Always a flat fee: algod's suggested params come back with flatFee false, which
// makes algosdk treat `fee` as per-byte (TASK-67: 396000 online, 212000 offline).
export function buildWalletKeyregTxn(input: WalletKeyregInput): algosdk.Transaction {
	const minFee = keyregFee(null, input.params.minFee);
	// Offline is a keyreg with no keys. Never set nonParticipation: it marks the account
	// permanently non-participating, so it can never go online again (TASK-78).
	if (input.offline) {
		return algosdk.makeKeyRegistrationTxnWithSuggestedParamsFromObject({
			sender: input.sender,
			suggestedParams: { ...input.params, minFee, fee: minFee, flatFee: true }
		});
	}
	const invalid = keyregRangeError(input, input.params.lastValid);
	if (invalid) throw new Error(invalid);
	return algosdk.makeKeyRegistrationTxnWithSuggestedParamsFromObject({
		sender: input.sender,
		voteKey: Buffer.from(input.votingKey, 'base64'),
		selectionKey: Buffer.from(input.selectionKey, 'base64'),
		stateProofKey: Buffer.from(input.stateProofKey, 'base64'),
		voteFirst: input.firstRound,
		voteLast: input.lastRound,
		voteKeyDilution: input.keyDilution,
		suggestedParams: {
			...input.params,
			minFee,
			fee: keyregFee(input.fee, input.params.minFee),
			flatFee: true
		}
	});
}

type KeyregSend = {
	/** The keyreg account the lock is kept under. */
	account: string;
	action: KeyregAction;
	txns: algosdk.Transaction[];
	/** The transaction the lock names: the keyreg, or the contract's participate call. */
	txid: string;
};

/**
 * Signs a keyreg, then sends it. Its lock is written before anything is submitted, so another tab, a
 * reopened dialog or a reload knows of it while it can still land. A lock that appeared while the
 * wallet was signing refuses a registration; going offline is never refused.
 * Throws when nothing was submitted. Once submitted it always returns an outcome.
 */
export async function sendKeyreg(
	{ account, action, txns, txid }: KeyregSend,
	deps: {
		sign: (txns: algosdk.Transaction[]) => Promise<Uint8Array[]>;
		send: SendDependencies;
		/** The lock is written and the submission starts. */
		onSubmitting?: () => void;
		onConfirming?: () => void;
	}
): Promise<Outcome> {
	const signed = await deps.sign(txns);
	if (!signed || signed.length === 0) throw new Error('Failed to sign transaction');
	const outcome = await sendAndConfirm(
		signed,
		{
			send: deps.send.send,
			waitForConfirmation: (id) => {
				deps.onConfirming?.();
				return deps.send.waitForConfirmation(id);
			}
		},
		{
			beforeSend: ({ lastValid }) => {
				// No await between the check and the lock, or two dialogs could both pass it.
				if (action === 'register' && loadKeyregLocks(account).length > 0) {
					throw new Error(KEYREG_LOCKED_MESSAGE);
				}
				lockKeyreg(account, txid, lastValid, action);
				deps.onSubmitting?.();
			}
		}
	);
	if (outcome.status !== 'pending') dropKeyregLock(account, txid);
	return outcome;
}
