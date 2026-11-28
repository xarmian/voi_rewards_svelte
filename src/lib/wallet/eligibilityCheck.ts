import { contractIncentiveOf } from '$lib/chain/keyreg';
import type { LockContract } from '$lib/data/types';
import { comma } from '$lib/ds/format';
import { finite } from '$lib/home/headline';
import type { BlockRewardStatus } from '$lib/rewards/blockRewardStatus';
import { BALANCE_LABEL, BALANCE_RULE, isNodeAccount } from '$lib/rewards/transition';
import { getSupplyInfo, requireAccountInfo } from '$lib/stores/accounts';
import { algodClient } from '$lib/utils/algod';
import { accountEligibility, heartbeatHealth } from './nodeHealth';
import { bounded } from './read';

export type CheckKey = 'online' | 'fee' | 'balance' | 'health';
export type CheckLine = {
	key: CheckKey;
	ok: boolean | null;
	label: string;
	detail: string;
	fix?: { text: string; href: string };
};
export type AccountCheck = {
	address: string;
	contractId: number | null;
	owner: string;
	isNode: boolean;
	status: BlockRewardStatus;
	lines: CheckLine[];
};
export type EligibilityCheck = { accounts: AccountCheck[]; contracts: 'ready' | 'unavailable' };

export function eligibilityWalletLink(
	account: Pick<AccountCheck, 'address' | 'contractId' | 'owner'>
): string {
	return account.contractId === null
		? `/wallet/${account.address}`
		: `/wallet/${account.owner}#contracts`;
}

function duration(seconds: number): string {
	if (seconds >= 86400) return `${Math.floor(seconds / 86400)}d`;
	if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h`;
	return `${Math.floor(seconds / 60)}m`;
}

/** Browser reads only: no wallet connection, registration, or signing. */
export async function checkEligibility(address: string): Promise<EligibilityCheck> {
	const supply = await bounded(getSupplyInfo());
	if (!supply) throw new Error('Network supply unavailable');
	const onlineStake = finite(supply['online-money']);
	let contracts: EligibilityCheck['contracts'] = 'ready';
	let pastedContract: LockContract | null = null;
	let locks: LockContract[] = [];
	try {
		// The mounted checker needs Mimir; rendering the notice on the server does not.
		const { getLockContractByAddress, getLockContractsByOwner } = await import(
			'$lib/services/lockvest'
		);
		pastedContract = await bounded(getLockContractByAddress(address));
		if (!pastedContract) locks = await bounded(getLockContractsByOwner(address));
	} catch {
		contracts = 'unavailable';
	}

	async function readAccount(address: string, lock: LockContract | null): Promise<AccountCheck> {
		const [account, application] = await Promise.all([
			bounded(requireAccountInfo(address)),
			lock === null ? null : bounded(algodClient.getApplicationByID(lock.contractId).do())
		]);
		const program = application?.params?.approvalProgram;
		const incentive = lock === null ? null : await contractIncentiveOf(async () => program);
		const identity = {
			address,
			contractId: lock?.contractId ?? null,
			owner: lock?.global_owner ?? address
		};
		const href = eligibilityWalletLink(identity);
		const { status } = accountEligibility(address, account, incentive);
		const heartbeat = heartbeatHealth({
			round: account.round ?? supply!['current-round'],
			lastProposed: account.lastProposed,
			lastHeartbeat: account.lastHeartbeat,
			amount: account.amount,
			onlineStake,
			eligible: account.incentiveEligible === true
		});
		const online = account.status === 'Online';
		const onlineReason = status.reasons.find(
			({ code }) => code === 'keys-expired' || code === 'suspended' || code === 'offline'
		);
		const contractReason = status.reasons.find(({ code }) => code === 'contract');
		const feeOk = account.incentiveEligible === true;
		const balanceOk = !status.reasons.some(
			({ code }) => code === 'below-range' || code === 'above-range'
		);
		const healthOk =
			!online || !heartbeat || heartbeat.overdueAfter === null
				? null
				: heartbeat.silentRounds <= heartbeat.overdueAfter;
		const ages = [heartbeat?.lastProposedSeconds, heartbeat?.lastHeartbeatSeconds].filter(
			(age): age is number => age != null
		);
		const healthDetail =
			healthOk === null
				? online
					? 'Not enough data to judge.'
					: 'Health shows once the account is online.'
				: `Last seen ${duration(Math.min(...ages))} ago.${healthOk ? '' : ' It has been silent longer than expected; check the node is running and synced.'}`;
		return {
			...identity,
			isNode: isNodeAccount({
				isParticipating: online,
				voteLastValid: account.participation
					? finite(Number(account.participation.voteLastValid))
					: null
			}),
			status,
			lines: [
				{
					key: 'online',
					label: 'Online with live participation keys',
					ok: online && !onlineReason,
					detail: onlineReason?.text ?? 'Online.',
					...(onlineReason
						? {
								fix:
									onlineReason.code === 'offline'
										? { text: 'Set up a node', href: '/how_to_node' }
										: { text: 'Renew participation keys', href }
							}
						: {})
				},
				{
					key: 'fee',
					label: 'Registered with the 2 VOI incentive fee',
					ok: feeOk,
					detail:
						contractReason?.text ??
						(feeOk
							? 'Registered with the 2 VOI incentive fee.'
							: online
								? status.reasons.find(({ code }) => code === 'not-opted-in')!.text
								: 'Registering keys with the 2 VOI fee makes the account incentive-eligible.'),
					...(!feeOk && !contractReason
						? { fix: { text: 'Re-register with the 2 VOI fee', href } }
						: {})
				},
				{
					key: 'balance',
					label: BALANCE_LABEL,
					ok: balanceOk,
					detail: `Balance ${comma(Number(account.amount) / 1e6, 6)} VOI.${balanceOk ? '' : ` ${BALANCE_RULE}`}`
				},
				{
					key: 'health',
					label: 'Node healthy',
					ok: healthOk,
					detail: healthDetail,
					...(healthOk === false ? { fix: { text: 'Node setup guide', href: '/how_to_node' } } : {})
				}
			]
		};
	}

	const seen = new Set<number>();
	const uniqueLocks = locks.filter(({ contractId }) => {
		if (seen.has(contractId)) return false;
		seen.add(contractId);
		return true;
	});
	if (pastedContract) return { accounts: [await readAccount(address, pastedContract)], contracts };

	const [account, contractResults] = await Promise.all([
		readAccount(address, null),
		Promise.allSettled(uniqueLocks.map((lock) => readAccount(lock.contractAddress, lock)))
	]);
	const accounts = [account];
	for (const result of contractResults) {
		if (result.status === 'fulfilled') accounts.push(result.value);
		else contracts = 'unavailable';
	}
	return { accounts, contracts };
}
