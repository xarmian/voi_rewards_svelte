<script module lang="ts">
	import { SvelteSet } from 'svelte/reactivity';
	import {
		checkEligibility,
		eligibilityWalletLink,
		type EligibilityCheck,
		type AccountCheck
	} from '$lib/wallet/eligibilityCheck';
	const checks = new Map<string, { at: number; request: Promise<EligibilityCheck> }>();
	const dismissedWarnings = new SvelteSet<string>();
	const dismissalKey = 'voirewards:realtime-banner-dismissed';
</script>

<script lang="ts">
	import { selectedWallet } from '$lib/chain/wallet.svelte';
	import { Button } from '$lib/ds/Button';
	import { shortAddr } from '$lib/ds/format';
	import { toneClasses } from '$lib/ds/types';
	import {
		BANNER_BUTTON,
		bannerText,
		bannerMode,
		countdownText,
		reasonsText,
		rewardsPhase,
		warningText
	} from '$lib/rewards/transition';

	let mounted = $state(false);
	let now = $state(0);
	let dismissed = $state(false);
	let checkedAddress: string | undefined;
	let checkedAccounts = $state.raw<AccountCheck[]>([]);
	const warning = $derived(
		checkedAccounts.find(
			(account) =>
				account.isNode && !account.status.registered && !dismissedWarnings.has(account.address)
		) ?? null
	);
	const phase = $derived(rewardsPhase(now));
	const countdown = $derived(countdownText(now));
	const checkHref = $derived(
		$selectedWallet
			? `/?address=${encodeURIComponent($selectedWallet.address)}#check-eligibility`
			: '/#check-eligibility'
	);

	$effect(() => {
		try {
			dismissed = localStorage.getItem(dismissalKey) === '1';
		} catch {
			/* Private mode. */
		}
		now = Date.now();
		mounted = true;
		const timer = setInterval(() => {
			now = Date.now();
		}, 60000);
		return () => clearInterval(timer);
	});

	$effect(() => {
		const address = $selectedWallet?.address;
		// Revisit the cache on every clock tick as well as on account changes.
		void now;
		if (!address || address !== checkedAddress) {
			checkedAddress = address;
			checkedAccounts = [];
		}
		if (!mounted || !address) return;
		let active = true;
		let entry = checks.get(address);
		if (!entry || Date.now() - entry.at >= 5 * 60 * 1000) {
			entry = { at: Date.now(), request: checkEligibility(address) };
			checks.set(address, entry);
		}
		void entry.request
			.then((result) => {
				if (active) checkedAccounts = result.accounts;
			})
			.catch(() => {
				if (checks.get(address) === entry) checks.delete(address);
				/* Keep the previous warning, or the default notice, on failed reads. */
			});
		return () => {
			active = false;
		};
	});

	function dismiss() {
		if (warning) {
			dismissedWarnings.add(warning.address);
			return;
		}
		dismissed = true;
		try {
			localStorage.setItem(dismissalKey, '1');
		} catch {
			/* Still dismiss this visit. */
		}
	}
</script>

{#if mounted && bannerMode({ warning: Boolean(warning), dismissed })}
	<div
		role="region"
		aria-label="Rewards change notice"
		class="border-b border-line text-sm {toneClasses[warning ? 'warn' : 'info']}"
	>
		<div class="container-page flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
			<p class="min-w-0 basis-full md:flex-1 md:basis-auto">
				{#if warning}
					{warningText(
						warning.contractId === null ? shortAddr(warning.address) : 'A staking contract',
						phase
					)}
					{reasonsText(warning.status)}
				{:else}
					{bannerText(phase)}
					{#if countdown}<span class="whitespace-nowrap font-bold">{countdown}</span>{/if}
				{/if}
			</p>
			<div class="flex items-center gap-2">
				<Button
					size="sm"
					variant="soft"
					href={warning ? eligibilityWalletLink(warning) : checkHref}
				>
					{warning ? 'Fix it' : BANNER_BUTTON}
				</Button>
				<button
					type="button"
					aria-label="Dismiss"
					onclick={dismiss}
					class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-ds-sm text-xl"
					>×</button
				>
			</div>
		</div>
	</div>
{/if}
