import { expect, test } from 'vitest';
import {
	addPendingApproval,
	loadPendingApprovals,
	removePendingApproval,
	type PendingApproval
} from './pendingApprovals';

function fakeStorage() {
	const values = new Map<string, string>();
	return {
		get length() {
			return values.size;
		},
		key: (index: number) => [...values.keys()][index] ?? null,
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => void values.set(key, value),
		removeItem: (key: string) => void values.delete(key)
	};
}
const grant: PendingApproval = {
	wallet: 'OWNER',
	tokenId: '7',
	spender: 'SPENDER',
	kind: 'grant',
	amount: '5',
	txId: 'GRANT',
	lastValid: 95,
	createdAt: 1
};
const revoke: PendingApproval = {
	...grant,
	kind: 'revoke',
	amount: '0',
	txId: 'REVOKE',
	createdAt: 2
};

test('a grant and a revoke for one spender are both kept, and removing one leaves the other', () => {
	const storage = fakeStorage();
	addPendingApproval(grant, storage);
	addPendingApproval(revoke, storage);
	storage.setItem('voirewards:pending-approvals:OWNER:BAD', '{"txId":"BAD"}');
	expect(loadPendingApprovals('OWNER', storage)).toEqual([grant, revoke]);
	expect(loadPendingApprovals('OTHER', storage)).toEqual([]);
	removePendingApproval('OWNER', 'GRANT', storage);
	expect(loadPendingApprovals('OWNER', storage)).toEqual([revoke]);
});

test('a failed write throws', () => {
	const storage = {
		...fakeStorage(),
		setItem: () => {
			throw new Error('quota');
		}
	};
	expect(() => addPendingApproval(grant, storage)).toThrow('quota');
});
