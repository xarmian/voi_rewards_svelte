<script lang="ts">
	import Button from '$lib/ds/Button/Button.svelte';
	import CopyButton from '$lib/ds/CopyButton/CopyButton.svelte';
	import { MISSING, comma, pct } from '$lib/ds/format';
	import type { ListedProposer } from './proposerView';
	import type { BalanceState } from './balanceSource.svelte';

	let {
		row,
		balance,
		share,
		eligible,
		onnickname
	}: {
		row: ListedProposer;
		balance: BalanceState | undefined;
		/** Undefined leaves the row out, for a capped week whose total is not the week's. */
		share: number | null | undefined;
		eligible: boolean | undefined;
		onnickname: (row: ListedProposer) => void;
	} = $props();

	function balanceText(value: BalanceState | undefined): string {
		if (value === 'loading') return 'Loading…';
		if (value === 'error') return 'Unavailable';
		return value === undefined ? MISSING : `${comma(value, 2)} VOI`;
	}
</script>

<div class="space-y-3">
	<div class="flex flex-wrap items-start gap-2">
		<p class="min-w-0 break-all text-label text-ink-muted">{row.proposer}</p>
		<CopyButton text={row.proposer} what="address" />
	</div>
	{#if row.name}
		<div class="flex flex-wrap items-start gap-2">
			<a
				href="https://app.envoi.sh/#/{encodeURIComponent(row.name)}"
				target="_blank"
				rel="noopener noreferrer"
				class="min-w-0 break-all text-accent underline">{row.name}</a
			>
			<CopyButton text={row.name} what="enVoi name" />
		</div>
	{/if}
	<div class="flex flex-wrap gap-2">
		<Button variant="soft" size="sm" href="/wallet/{row.proposer}">Open wallet</Button>
		<Button
			variant="soft"
			size="sm"
			href="https://block.voi.network/explorer/account/{row.proposer}/transactions"
			target="_blank"
			rel="noopener noreferrer"
			>View in explorer<span class="sr-only"> (opens in a new tab)</span></Button
		>
		<Button variant="soft" size="sm" onclick={() => onnickname(row)}
			>{row.nickname ? 'Edit nickname' : 'Add nickname'}</Button
		>
	</div>
	<dl class="grid gap-x-4 gap-y-2 sm:grid-cols-[auto_1fr]">
		<dt class="text-micro text-ink-muted">Account balance</dt>
		<dd class="num" aria-busy={balance === 'loading'}>{balanceText(balance)}</dd>
		<dt class="text-micro text-ink-muted">Blocks proposed</dt>
		<dd class="num">{comma(row.blocks)}</dd>
		<dt class="text-micro text-ink-muted">Blocks rewarded</dt>
		<dd class="num">{comma(row.rewardedBlocks)}</dd>
		{#if share !== undefined}
			<dt class="text-micro text-ink-muted">Share of the week's blocks</dt>
			<dd class="num">{pct(share, 1)}</dd>
		{/if}
		<dt class="text-micro text-ink-muted">VOI earned</dt>
		<dd class="num">{comma(row.amount / 1e6, 2)}</dd>
		<dt class="text-micro text-ink-muted">Eligible now</dt>
		<dd>
			{#if eligible === undefined}<span aria-hidden="true">{MISSING}</span><span class="sr-only"
					>unknown</span
				>{:else}{eligible ? 'Eligible' : 'Not eligible'}{/if}
		</dd>
	</dl>
</div>
