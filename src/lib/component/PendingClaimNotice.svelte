<script lang="ts">
	import { createEventDispatcher, onDestroy, onMount } from 'svelte';
	import { createTrackingDeps } from '$lib/chain/trackingDeps';
	import { algodClient, algodIndexer } from '$lib/utils/algod';
	import { createClaimTracker, noticeLines, type PendingClaim } from './pendingClaims';

	/** One entry per transaction. The parent applies each settled event to its own list. */
	export let claims: PendingClaim[];

	const dispatch = createEventDispatcher<{
		settled: { txId: string; status: 'confirmed' | 'expired' };
	}>();
	const tracker = createClaimTracker(
		createTrackingDeps(algodClient, algodIndexer),
		(txId, status) => dispatch('settled', { txId, status })
	);

	// onMount does not run on the server, so nothing is tracked there.
	let mounted = false;
	onMount(() => {
		mounted = true;
	});
	$: if (mounted) tracker.sync(claims);
	onDestroy(tracker.stop);
</script>

<div
	role="status"
	class="p-2 bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300 rounded-md text-xs space-y-1 [overflow-wrap:anywhere]"
>
	{#each noticeLines(claims) as { text, txId }}
		<p>
			{text}
			{#if txId}
				<a
					href={`https://voiager.xyz/transaction/${txId}`}
					target="_blank"
					rel="noopener noreferrer"
					class="underline font-medium"
				>
					View transaction
				</a>
			{/if}
		</p>
	{/each}
</div>
