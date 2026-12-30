import algosdk from 'algosdk';
import { describe, expect, it, vi } from 'vitest';
import { repeatsTransaction, retryRecipients, sendGroups } from './groupSend';
import { buildPayment } from './txBuilders';
import { groupInfo, retryable, trackPending, type TrackedOutcome } from './sendAndConfirm';

function signedGroups() {
	const account = algosdk.generateAccount();
	return [1, 2].map((amount) => [
		algosdk
			.makePaymentTxnWithSuggestedParamsFromObject({
				sender: account.addr,
				receiver: account.addr,
				amount,
				suggestedParams: {
					fee: 1000,
					minFee: 1000,
					flatFee: true,
					firstValid: 1,
					lastValid: 100,
					genesisID: 'voimain-v1.0',
					genesisHash: new Uint8Array(32)
				}
			})
			.signTxn(account.sk)
	]);
}

describe('group retry safety', () => {
	it('never re-sends a pending group; only rejection or tracked expiry permits retry', async () => {
		const groups = signedGroups();
		const recipientsByGroup = [
			[{ address: 'A1' }, { address: 'A2' }],
			[{ address: 'B1' }, { address: 'B2' }]
		];
		const send = vi.fn(async (group: Uint8Array[]) => {
			if (group === groups[1])
				throw Object.assign(
					new Error(`TransactionPool.Remember: transaction ${'A'.repeat(52)}: refused`),
					{
						response: { status: 400 }
					}
				);
			return {};
		});
		const waitForConfirmation = vi.fn(async () => {
			throw new Error('wait timed out');
		});
		const outcomes: TrackedOutcome[] = await sendGroups(groups, { send, waitForConfirmation });
		expect(outcomes.map((o) => o.status)).toEqual(['pending', 'rejected']);
		expect(retryRecipients(outcomes, recipientsByGroup)).toEqual(recipientsByGroup[1]);
		const retryGroups = retryable(outcomes).map((index) => groups[index]);
		send.mockClear();
		await sendGroups(retryGroups, { send, waitForConfirmation });
		expect(send).toHaveBeenCalledTimes(1);
		expect(send).toHaveBeenCalledWith(groups[1]);
		expect(send).not.toHaveBeenCalledWith(groups[0]);

		const a = outcomes[0];
		if (a.status !== 'pending') throw new Error('A must stay pending');
		outcomes[0] = await trackPending(
			a,
			{
				pendingInfo: async () => ({}),
				indexerSearch: async () => ({ 'current-round': 101, transactions: [] }),
				// Expiry needs algod past the last valid round and an indexer that serves that block.
				algodRound: async () => 101,
				indexerHasBlock: async () => true
			},
			{ intervalMs: 1 }
		);
		expect(outcomes[0].status).toBe('expired');
		expect(retryRecipients(outcomes, recipientsByGroup)).toEqual(recipientsByGroup.flat());
	});

	it('retries only the overspend group when the other transaction is already in the ledger', async () => {
		const groups = signedGroups();
		const recipientsByGroup = [[{ address: 'A1' }, { address: 'A2' }], [{ address: 'B1' }]];
		const outcomes = await sendGroups(groups, {
			send: async (group) => {
				const reason =
					group === groups[0]
						? 'transaction already in ledger: TXID'
						: `transaction ${'A'.repeat(52)}: overspend`;
				const message = `TransactionPool.Remember: ${reason}`;
				throw Object.assign(new Error(message), { response: { status: 400 } });
			},
			waitForConfirmation: vi.fn()
		});
		expect(outcomes.map((outcome) => outcome.status)).toEqual(['pending', 'rejected']);
		expect(retryRecipients(outcomes, recipientsByGroup)).toEqual(recipientsByGroup[1]);
	});
});

describe('sendGroups beforeSend', () => {
	it('calls beforeSend with each group and index before its send', async () => {
		const groups = signedGroups();
		const beforeSend = vi.fn();
		const send = vi.fn(async (group: Uint8Array[]) => {
			const index = groups.indexOf(group);
			expect(beforeSend).toHaveBeenCalledTimes(index + 1);
			expect(beforeSend).toHaveBeenNthCalledWith(
				index + 1,
				{ status: 'pending', ...groupInfo(group) },
				index
			);
		});
		const outcomes = await sendGroups(groups, {
			send,
			beforeSend,
			waitForConfirmation: async () => ({ 'confirmed-round': 5 })
		});
		expect(outcomes.map((outcome) => outcome.status)).toEqual(['confirmed', 'confirmed']);
		expect(send).toHaveBeenCalledTimes(2);
		expect(beforeSend).toHaveBeenCalledTimes(2);
	});
});

describe('repeated transactions', () => {
	const from = algosdk.generateAccount().addr.toString();
	const group = (amounts: number[]) =>
		algosdk.assignGroupID(
			amounts.map((amount) =>
				buildPayment({
					from,
					to: from,
					amount,
					suggestedParams: {
						fee: 1000,
						minFee: 1000,
						flatFee: true,
						firstValid: 1,
						lastValid: 100,
						genesisID: 'voimain-v1.0',
						genesisHash: new Uint8Array(32)
					}
				})
			)
		);
	const sixteen = Array.from({ length: 16 }, (_, i) => i + 1);

	it.each([
		['two identical groups of 16', [sixteen, sixteen], true],
		['one payment twice in a group', [[1, 2, 1]], true],
		[
			'one row shared by groups that differ elsewhere',
			[sixteen, [...sixteen.slice(0, 15), 99]],
			false
		]
	])('%s', (_, groups, expected) => {
		expect(repeatsTransaction(groups.map(group))).toBe(expected);
	});
});
