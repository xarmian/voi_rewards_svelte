import algosdk from 'algosdk';
import { algodClient, algodIndexer } from './algod';
import { arc200 as Arc200Contract } from 'ulujs';
import { uniqBy } from 'lodash-es';
import { readAllPages } from '$lib/services/mimirPages';
import { sendAndConfirm } from '$lib/chain/sendAndConfirm';
import { createSendDeps } from '$lib/chain/trackingDeps';
import type { TokenApproval } from '$lib/types/assets';

export type ApprovalOutcome =
	/** Building, signing or recording failed: nothing was submitted. */
	| { status: 'not-sent'; error: string }
	/** The node definitively refused it. */
	| { status: 'rejected'; txId: string; error: string }
	| { status: 'confirmed'; txId: string }
	/** Submitted, outcome unknown: it may still take effect. */
	| { status: 'pending'; txId: string; lastValid: number };

export type ApprovalHooks = {
	/** Runs after signing and before submission. When it throws, nothing is submitted. */
	beforeSend?(pending: { txId: string; lastValid: number }): void;
};

/**
 * Executes an ARC-200 transferFrom transaction
 * @param appId Application ID of the token contract
 * @param from Address to transfer from (owner of the tokens)
 * @param to Address to transfer to (recipient)
 * @param amount Amount to transfer in base units
 * @param sender Address of the spender executing the transfer
 * @param signer Function to sign the transactions
 * @returns Transaction result with txId and success status
 */
export async function arc200TransferFrom(
	appId: number,
	from: string,
	to: string,
	amount: string | number | bigint,
	sender: string,
	signer: (txns: algosdk.Transaction[]) => Promise<Uint8Array[]>
): Promise<{ success: boolean; txId: string; error?: string }> {
	try {
		// Create Contract instance with algod and indexer
		const contract = new Arc200Contract(appId, algodClient, algodIndexer, {
			acc: {
				addr: sender,
				sk: new Uint8Array()
			}
		});

		// Create the transaction for transferFrom
		const txn = await contract.arc200_transferFrom(
			from,
			to,
			BigInt(amount.toString()),
			true,
			false
		);

		if (!txn.success) {
			throw new Error('Failed to create transaction');
		}

		// decode the transactions
		const decodedTxns: algosdk.Transaction[] = txn.txns.map((txn) =>
			algosdk.decodeUnsignedTransaction(Buffer.from(txn, 'base64'))
		);

		// Sign transaction
		const signedTxnBytes = await signer(decodedTxns);
		if (!signedTxnBytes || signedTxnBytes.length === 0) {
			throw new Error('Failed to sign transaction');
		}

		// Send transaction
		const response = await algodClient.sendRawTransaction(signedTxnBytes).do();

		// Wait for confirmation
		await algosdk.waitForConfirmation(algodClient, response.txid, 4);

		return {
			success: true,
			txId: response.txid
		};
	} catch (error) {
		console.error('Error in arc200TransferFrom:', error);
		const errorMessage = error instanceof Error ? error.message : 'Transaction failed';
		return {
			success: false,
			txId: '',
			error: errorMessage
		};
	}
}

/**
 * Creates an ARC-200 approval allowing a spender to transfer tokens on behalf of the owner
 * @param appId Application ID of the token contract
 * @param spender Address that will be allowed to spend tokens
 * @param amount Amount to approve in base units
 * @param sender Address of the owner creating the approval
 * @param signer Function to sign the transactions
 * @param hooks Optional beforeSend hook
 * @returns What is known about the change; see ApprovalOutcome
 */
export async function arc200Approve(
	appId: number,
	spender: string,
	amount: string | number | bigint,
	sender: string,
	signer: (txns: algosdk.Transaction[]) => Promise<Uint8Array[]>,
	hooks: ApprovalHooks = {}
): Promise<ApprovalOutcome> {
	try {
		// Create Contract instance with algod and indexer
		const contract = new Arc200Contract(appId, algodClient, algodIndexer, {
			acc: {
				addr: sender,
				sk: new Uint8Array()
			}
		});

		// Create the transaction for approve
		const txn = await contract.arc200_approve(spender, BigInt(amount.toString()), true, false);

		if (!txn.success) {
			throw new Error('Failed to create approval transaction');
		}

		// decode the transactions
		const decodedTxns: algosdk.Transaction[] = txn.txns.map((txn) =>
			algosdk.decodeUnsignedTransaction(Buffer.from(txn, 'base64'))
		);

		// Sign transaction
		const signedTxnBytes = await signer(decodedTxns);
		if (!signedTxnBytes || signedTxnBytes.length === 0) {
			throw new Error('Failed to sign transaction');
		}

		const outcome = await sendAndConfirm(signedTxnBytes, createSendDeps(algodClient), {
			beforeSend: ({ firstTxId, lastValid }) => hooks.beforeSend?.({ txId: firstTxId, lastValid })
		});
		const txId = outcome.txIds[0];
		if (outcome.status === 'rejected') return { status: 'rejected', txId, error: outcome.error };
		if (outcome.status === 'confirmed') return { status: 'confirmed', txId };
		return { status: 'pending', txId, lastValid: outcome.lastValid };
	} catch (error) {
		// sendAndConfirm never throws once it has submitted, so nothing was sent here.
		console.error('Error in arc200Approve:', error);
		return {
			status: 'not-sent',
			error: error instanceof Error ? error.message : 'Approval transaction failed'
		};
	}
}

/**
 * Revokes an ARC-200 approval by setting it to zero
 * @param appId Application ID of the token contract
 * @param spender Address that will no longer be allowed to spend tokens
 * @param sender Address of the owner revoking the approval
 * @param signer Function to sign the transactions
 * @param hooks Optional beforeSend hook
 * @returns What is known about the change; see ApprovalOutcome
 */
export async function arc200RevokeApproval(
	appId: number,
	spender: string,
	sender: string,
	signer: (txns: algosdk.Transaction[]) => Promise<Uint8Array[]>,
	hooks: ApprovalHooks = {}
): Promise<ApprovalOutcome> {
	// Revoking approval is done by setting the approval amount to 0
	return arc200Approve(appId, spender, 0, sender, signer, hooks);
}

/**
 * Fetches active approvals for tokens owned by the specified address
 * @param walletAddress The wallet address to check for approvals
 * @returns List of active approvals where the specified address is the owner
 * @throws When the lookup fails (network error, non-OK response or bad JSON), so a failure is
 * never mistaken for an account with no approvals
 */
export async function fetchOutgoingApprovals(walletAddress: string): Promise<TokenApproval[]> {
	const url = new URL('https://voi-mainnet-mimirapi.voirewards.com/arc200/approvals');
	url.searchParams.append('owner', walletAddress);

	const approvals = await readAllPages<TokenApproval>(url.toString(), 'approvals');
	if (
		approvals.some(
			(approval) => typeof approval?.amount !== 'string' || !/^\d+$/.test(approval.amount)
		)
	) {
		// A malformed entry fails the whole lookup: dropping it would hide a live approval.
		throw new Error('Malformed approvals response');
	}
	// An approval can come twice when the list moves between pages. The first is the newer one, and
	// it counts even when its amount is 0, so this comes before the filter.
	return uniqBy(approvals, (a) => `${a.contractId}:${a.owner}:${a.spender}`)
		.map((approval) => ({
			contractId: approval.contractId,
			owner: approval.owner,
			spender: approval.spender,
			amount: approval.amount,
			timestamp: approval.timestamp,
			round: approval.round,
			transactionId: approval.transactionId
		}))
		.filter((approval) => approval.amount !== '0');
}
