export type PendingApproval = {
	wallet: string;
	tokenId: string;
	spender: string;
	kind: 'grant' | 'revoke';
	amount: string; // base units
	txId: string;
	lastValid: number;
	createdAt: number;
};
export type PendingApprovalStorage = Pick<
	Storage,
	'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'
>;

const prefix = 'voirewards:pending-approvals:';
const walletPrefix = (wallet: string) => `${prefix}${wallet}:`;
// One key per change, so two tabs adding at once never overwrite each other's record.
const storageKey = (wallet: string, txId: string) => `${walletPrefix(wallet)}${txId}`;

// Revocations that were sent although their record couldn't be saved.
const unsaved = new Map<string, PendingApproval>();
// Settled records that storage refused to remove, so they aren't settled again and again.
const unremovable = new Set<string>();

// Resolve on each call so importing this module during SSR never captures browser storage.
function resolveStorage(storage?: PendingApprovalStorage): PendingApprovalStorage | undefined {
	return storage ?? globalThis.localStorage;
}

function validRecord(value: unknown, wallet: string, key: string): value is PendingApproval {
	if (typeof value !== 'object' || value === null) return false;
	const entry = value as Partial<PendingApproval>;
	return (
		entry.wallet === wallet &&
		typeof entry.tokenId === 'string' &&
		typeof entry.spender === 'string' &&
		(entry.kind === 'grant' || entry.kind === 'revoke') &&
		typeof entry.amount === 'string' &&
		/^\d+$/.test(entry.amount) &&
		typeof entry.txId === 'string' &&
		key === storageKey(wallet, entry.txId) &&
		Number.isFinite(entry.lastValid) &&
		Number.isFinite(entry.createdAt)
	);
}

export function isPendingApprovalKey(key: string): boolean {
	return key.startsWith(prefix);
}

export function loadPendingApprovals(
	wallet: string,
	storage?: PendingApprovalStorage
): PendingApproval[] {
	const records = [...unsaved.values()].filter((record) => record.wallet === wallet);
	try {
		const resolved = resolveStorage(storage);
		for (let index = 0; index < (resolved?.length ?? 0); index++) {
			const key = resolved?.key(index);
			if (!key?.startsWith(walletPrefix(wallet)) || unremovable.has(key)) continue;
			try {
				const value: unknown = JSON.parse(resolved?.getItem(key) ?? 'null');
				if (validRecord(value, wallet, key)) records.push(value);
			} catch {
				// Not a record of ours.
			}
		}
	} catch {
		// Storage can't be read. A new grant still can't slip through: saving its record fails too.
	}
	return records.sort((a, b) => a.createdAt - b.createdAt);
}

export function hasPendingApproval(
	wallet: string,
	tokenId: string,
	spender: string,
	storage?: PendingApprovalStorage
): boolean {
	return loadPendingApprovals(wallet, storage).some(
		(record) => record.tokenId === tokenId && record.spender === spender
	);
}

/** Saves the record. Throws when it can't, so the caller can decide not to send. */
export function addPendingApproval(
	record: PendingApproval,
	storage?: PendingApprovalStorage
): void {
	const resolved = resolveStorage(storage);
	if (!resolved) throw new Error('Storage is not available');
	resolved.setItem(storageKey(record.wallet, record.txId), JSON.stringify(record));
}

/** Keeps a record for this page only, for a revocation that is sent although saving it failed. */
export function holdPendingApproval(record: PendingApproval): void {
	unsaved.set(storageKey(record.wallet, record.txId), record);
}

export function removePendingApproval(
	wallet: string,
	txId: string,
	storage?: PendingApprovalStorage
): void {
	const key = storageKey(wallet, txId);
	unsaved.delete(key);
	try {
		resolveStorage(storage)?.removeItem(key);
	} catch {
		unremovable.add(key);
	}
}
