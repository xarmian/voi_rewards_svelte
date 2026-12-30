import algosdk from 'algosdk';
import { beforeEach, expect, test, vi } from 'vitest';
import { arc200Approve, arc200TransferFrom } from './arc200';

const mocks = vi.hoisted(() => ({
	send: vi.fn(),
	status: vi.fn(),
	pendingInfo: vi.fn(),
	build: vi.fn()
}));

vi.mock('./algod', () => ({
	algodClient: {
		sendRawTransaction: (group: Uint8Array[]) => ({ do: () => mocks.send(group) }),
		status: () => ({ do: mocks.status }),
		statusAfterBlock: () => ({ do: mocks.status }),
		pendingTransactionInformation: () => ({ do: mocks.pendingInfo })
	},
	algodIndexer: {}
}));
vi.mock('ulujs', () => ({
	arc200: class {
		arc200_approve = mocks.build;
		arc200_transferFrom = mocks.build;
	}
}));

const account = algosdk.generateAccount();
const owner = account.addr.toString();
const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
	sender: account.addr,
	receiver: account.addr,
	amount: 1,
	suggestedParams: {
		fee: 1000,
		minFee: 1000,
		flatFee: true,
		firstValid: 1,
		lastValid: 95,
		genesisID: 'voimain-v1.0',
		genesisHash: new Uint8Array(32)
	}
});
const sign = async (txns: algosdk.Transaction[]) => txns.map((t) => t.signTxn(account.sk));
const pending = { status: 'pending', txId: txn.txID(), lastValid: 95 };

beforeEach(() => {
	vi.resetAllMocks();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	mocks.build.mockResolvedValue({
		success: true,
		txns: [Buffer.from(algosdk.encodeUnsignedTransaction(txn)).toString('base64')]
	});
	mocks.send.mockResolvedValue({ txid: txn.txID() });
	mocks.status.mockResolvedValue({ lastRound: 10n });
	mocks.pendingInfo.mockResolvedValue({ confirmedRound: 11n });
});

test('a lost answer after the node accepted is pending, with the signed txId', async () => {
	mocks.send.mockRejectedValue(new TypeError('fetch failed'));
	expect(await arc200Approve(7, owner, 5n, owner, sign)).toEqual(pending);
	expect(mocks.send).toHaveBeenCalledOnce();
});

test('a failed confirmation wait after submission is pending, with the signed txId', async () => {
	mocks.status.mockRejectedValue(new TypeError('fetch failed'));
	expect(await arc200Approve(7, owner, 5n, owner, sign)).toEqual(pending);
	expect(mocks.send).toHaveBeenCalledOnce();
});

test('a definitive node refusal is rejected', async () => {
	const message = `Network request error. Received status 400 (Bad Request): TransactionPool.Remember: transaction ${txn.txID()}: overspend`;
	mocks.send.mockRejectedValue(Object.assign(new Error(message), { response: { status: 400 } }));
	expect(await arc200Approve(7, owner, 5n, owner, sign)).toEqual({
		status: 'rejected',
		txId: txn.txID(),
		error: message
	});
});

test('a refused signature is not-sent and submits nothing', async () => {
	const refuse = vi.fn().mockRejectedValue(new Error('User rejected transaction signing'));
	expect(await arc200Approve(7, owner, 5n, owner, refuse)).toEqual({
		status: 'not-sent',
		error: 'User rejected transaction signing'
	});
	expect(mocks.send).not.toHaveBeenCalled();
});

test('beforeSend runs before submission, and nothing is submitted when it throws', async () => {
	const beforeSend = vi.fn(() => expect(mocks.send).not.toHaveBeenCalled());
	expect(await arc200Approve(7, owner, 5n, owner, sign, { beforeSend })).toEqual({
		status: 'confirmed',
		txId: txn.txID()
	});
	expect(beforeSend).toHaveBeenCalledExactlyOnceWith({ txId: txn.txID(), lastValid: 95 });
	expect(mocks.send).toHaveBeenCalledOnce();

	mocks.send.mockClear();
	const failing = () => {
		throw new Error('Not recorded');
	};
	expect(await arc200Approve(7, owner, 5n, owner, sign, { beforeSend: failing })).toEqual({
		status: 'not-sent',
		error: 'Not recorded'
	});
	expect(mocks.send).not.toHaveBeenCalled();
});

test('a transfer whose answer was lost is pending, with the signed txId', async () => {
	mocks.send.mockRejectedValue(new TypeError('fetch failed'));
	expect(await arc200TransferFrom(7, owner, owner, 5n, owner, sign)).toEqual(pending);
	expect(mocks.send).toHaveBeenCalledOnce();
});

test('a transfer that the node refused is rejected', async () => {
	const message = `Network request error. Received status 400 (Bad Request): TransactionPool.Remember: transaction ${txn.txID()}: overspend`;
	mocks.send.mockRejectedValue(Object.assign(new Error(message), { response: { status: 400 } }));
	expect(await arc200TransferFrom(7, owner, owner, 5n, owner, sign)).toEqual({
		status: 'rejected',
		txId: txn.txID(),
		error: message
	});
});

test('a transfer with a refused signature is not-sent and submits nothing', async () => {
	const refuse = vi.fn().mockRejectedValue(new Error('User rejected transaction signing'));
	expect(await arc200TransferFrom(7, owner, owner, 5n, owner, refuse)).toEqual({
		status: 'not-sent',
		error: 'User rejected transaction signing'
	});
	expect(mocks.send).not.toHaveBeenCalled();
});
