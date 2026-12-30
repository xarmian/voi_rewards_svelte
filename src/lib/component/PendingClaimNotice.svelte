<script lang="ts">
	import { uniq } from 'lodash-es';

	/** One entry per link. With tokens, the transaction holds one claim for each name listed. */
	export let transactions: Array<{ txId: string; tokens?: string[] }>;

	$: count = transactions.reduce((sum, { tokens }) => sum + (tokens?.length ?? 1), 0);
</script>

<div
	role="status"
	class="p-2 bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300 rounded-md text-xs space-y-1 [overflow-wrap:anywhere]"
>
	<p>
		{count === 1
			? 'Your claim was sent but is not confirmed yet.'
			: `${count} claims were sent but are not confirmed yet.`}
		{transactions.length === 1 ? 'Check the transaction' : 'Check the transactions'} before you claim
		again.
	</p>
	{#each transactions as { txId, tokens }}
		<p>
			{#if tokens}{uniq(tokens).join(', ')}:{/if}
			<a
				href={`https://voiager.xyz/transaction/${txId}`}
				target="_blank"
				rel="noopener noreferrer"
				class="underline font-medium"
			>
				View transaction
			</a>
		</p>
	{/each}
</div>
