import algosdk from 'algosdk';
import { expect, test, vi } from 'vitest';
import { createPendingTracker, loadPending } from '$lib/chain/pendingSends';
import { groupInfo, sendAndConfirm } from '$lib/chain/sendAndConfirm';
import { signingHarness } from './pageSigningHarness';
test('Bridge builds and signs from the page account while a different account was last used', async () => {
	const h = signingHarness('BridgeModal', 'handleSubmit', 'Y');
	h.context.$selectedWallet = { address: 'X', app: 'defly' };
	h.context.algodClient = { getTransactionParams: () => ({ do: async () => ({}) }) };
	h.context.BRIDGE_ADDRESS = 'BRIDGE';
	h.context.TextEncoder = TextEncoder;
	const build = vi.fn(() => ({ sender: 'Y' }));
	const sign = vi.fn().mockRejectedValue(new Error('Signing stopped for test'));
	h.context.buildPayment = build;
	h.context.signTransactions = sign;
	await h.run();
	expect(build).toHaveBeenCalledWith(expect.objectContaining({ from: 'Y' }));
	expect(sign).toHaveBeenCalledExactlyOnceWith([[{ sender: 'Y' }]], {
		address: 'Y',
		walletId: 'pera'
	});
});

// Submits a signed bridge payment and stops while it waits for confirmation.
async function submitBridge() {
	const account = algosdk.generateAccount();
	const signed = algosdk
		.makePaymentTxnWithSuggestedParamsFromObject({
			sender: account.addr,
			receiver: account.addr,
			amount: 1,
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
		.signTxn(account.sk);
	const data = new Map<string, string>();
	const storage = {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => void data.set(key, value),
		removeItem: (key: string) => void data.delete(key)
	};
	const pendingInfo = vi.fn(async () => ({ 'confirmed-round': 5 }));
	const openTracker = () =>
		createPendingTracker({
			kind: 'bridge',
			wallet: 'Y',
			storage,
			deps: {
				pendingInfo,
				indexerSearch: async () => ({ 'current-round': 50, transactions: [] }),
				algodRound: async () => 50,
				indexerHasBlock: async () => false
			},
			onChange: vi.fn()
		});
	const tracker = openTracker();
	const waiting = Promise.withResolvers<{ 'confirmed-round': number }>();
	const waitForConfirmation = vi.fn(() => waiting.promise);
	const h = signingHarness('BridgeModal', 'handleSubmit', 'Y');
	const startBridgeMonitoring = vi.fn();
	Object.assign(h.context, {
		algodClient: { getTransactionParams: () => ({ do: async () => ({}) }) },
		BRIDGE_ADDRESS: 'BRIDGE',
		TextEncoder,
		buildPayment: () => ({}),
		signTransactions: async () => [signed],
		sendAndConfirm,
		sendDeps: { send: async () => {}, waitForConfirmation },
		tracker,
		startBridgeMonitoring
	});
	const submitting = h.run();
	await vi.waitFor(() => expect(waitForConfirmation).toHaveBeenCalledOnce());
	return {
		h,
		data,
		storage,
		openTracker,
		tracker,
		startBridgeMonitoring,
		firstTxId: groupInfo([signed]).firstTxId,
		confirm: async () => {
			waiting.resolve({ 'confirmed-round': 5 });
			await submitting;
		}
	};
}

test('keeps a bridge record when the payment confirms after the dialog closed', async () => {
	const { h, data, storage, openTracker, tracker, startBridgeMonitoring, firstTxId, confirm } =
		await submitBridge();
	(h.context.pendingController as unknown as AbortController).abort();
	tracker.stop();
	await confirm();
	expect(startBridgeMonitoring).not.toHaveBeenCalled();
	expect(loadPending('Y', storage)).toMatchObject([
		{ kind: 'bridge', firstTxId, recipients: [{ address: 'DEST', amount: '1' }] }
	]);

	const reopened = openTracker();
	reopened.resume();
	await vi.waitFor(() => expect(reopened.entries()[0]?.status).toBe('confirmed'));
	expect(data.size).toBe(0);
});

test('clears a bridge record when the payment confirms while the dialog is open', async () => {
	const { storage, startBridgeMonitoring, firstTxId, confirm } = await submitBridge();
	expect(loadPending('Y', storage)).toMatchObject([{ kind: 'bridge', firstTxId }]);
	await confirm();
	expect(startBridgeMonitoring).toHaveBeenCalledExactlyOnceWith(firstTxId);
	expect(loadPending('Y', storage)).toEqual([]);
});
