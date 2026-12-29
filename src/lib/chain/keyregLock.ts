// Keyregs being sent, or sent but maybe not landed, by keyreg account (the keyreg sender: the wallet,
// or a staking contract's application address). While a lock is held, another registration for that
// account could pay the fee twice. A lock ends only when the transaction is proven to have landed or
// to be unable to land (see trackPending), so it is kept in storage across reloads.

export type KeyregAction = 'register' | 'offline';
export type KeyregLock = {
	account: string;
	txid: string;
	lastValid: number;
	action: KeyregAction;
	createdAt: number;
};

const prefix = 'voirewards:pending-keyregs:';
const accountPrefix = (account: string) => `${prefix}${account}:`;
// One key per transaction, so two tabs locking at once never overwrite each other's record.
const storageKey = (account: string, txid: string) => `${accountPrefix(account)}${txid}`;

// Every lock this page made or read, so one holds even when storage fails or is cleared.
const held = new Map<string, KeyregLock>();
// Dropped locks, in case storage refused to remove their record.
const dropped = new Set<string>();

function validLock(value: unknown, account: string, key: string): value is KeyregLock {
	if (typeof value !== 'object' || value === null) return false;
	const entry = value as Partial<KeyregLock>;
	return (
		entry.account === account &&
		typeof entry.txid === 'string' &&
		key === storageKey(account, entry.txid) &&
		Number.isFinite(entry.lastValid) &&
		(entry.action === 'register' || entry.action === 'offline') &&
		Number.isFinite(entry.createdAt)
	);
}

export function isKeyregLockKey(key: string): boolean {
	return key.startsWith(prefix);
}

/** Written just before the send. Never throws: a lock that can't be saved still holds for this page. */
export function lockKeyreg(
	account: string,
	txid: string,
	lastValid: number | bigint,
	action: KeyregAction
): void {
	const key = storageKey(account, txid);
	const lock = { account, txid, lastValid: Number(lastValid), action, createdAt: Date.now() };
	held.set(key, lock);
	try {
		globalThis.localStorage?.setItem(key, JSON.stringify(lock));
	} catch {
		// Held in memory above.
	}
}

/** The account's locks, oldest first, read from storage on every call: another tab may add one. */
export function loadKeyregLocks(account: string): KeyregLock[] {
	try {
		const storage = globalThis.localStorage;
		for (let index = 0; index < (storage?.length ?? 0); index++) {
			const key = storage.key(index);
			if (!key?.startsWith(accountPrefix(account)) || held.has(key) || dropped.has(key)) continue;
			try {
				const value: unknown = JSON.parse(storage.getItem(key) ?? 'null');
				if (validLock(value, account, key)) held.set(key, value);
			} catch {
				// Not a record of ours.
			}
		}
	} catch {
		// Storage can't be read: the locks held in memory still count.
	}
	return [...held.values()]
		.filter((lock) => lock.account === account)
		.sort((a, b) => a.createdAt - b.createdAt);
}

export function dropKeyregLock(account: string, txid: string): void {
	const key = storageKey(account, txid);
	held.delete(key);
	dropped.add(key);
	try {
		globalThis.localStorage?.removeItem(key);
	} catch {
		// Remembered as dropped above.
	}
}

// Tests only.
export function resetKeyregLocks(): void {
	held.clear();
	dropped.clear();
}

export const KEYREG_LOCKED_MESSAGE =
	'An earlier change for this account may still go through, so nothing was sent. You can register again once it is settled.';
