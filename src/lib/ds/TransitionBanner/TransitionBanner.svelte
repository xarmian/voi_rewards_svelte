<script module lang="ts">
	import {
		checkEligibility,
		eligibilityWalletLink,
		type EligibilityCheck,
		type AccountCheck
	} from '$lib/wallet/eligibilityCheck';
	const checks = new Map<string, Promise<EligibilityCheck>>();
	let warningDismissed = $state(false);
	const dismissalKey = 'voirewards:realtime-banner-dismissed';
</script>

<script lang="ts">
	import { selectedWallet } from '$lib/chain/wallet.svelte';
	import { Button } from '$lib/ds/Button';
	import { shortAddr } from '$lib/ds/format';
	import { toneClasses } from '$lib/ds/types';
	import { BLOCK_REWARD_REASON_SHORT } from '$lib/rewards/blockRewardStatus';
	import {
		BANNER_BUTTON,
		bannerText,
		countdownText,
		transitionPhase,
		warningText
	} from '$lib/rewards/transition';

	let mounted = $state(false);
	let now = $state(0);
	let dismissed = $state(false);
	let warning = $state.raw<AccountCheck | null>(null);
	const phase = $derived(transitionPhase(now));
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
		warning = null;
		if (!mounted || !address) return;
		let active = true;
		let request = checks.get(address);
		if (!request) {
			request = checkEligibility(address);
			checks.set(address, request);
		}
		void request
			.then((result) => {
				if (active)
					warning =
						result.accounts.find((account) => account.isNode && !account.status.registered) ?? null;
			})
			.catch(() => {
				/* Keep the default notice on failed reads. */
			});
		return () => {
			active = false;
		};
	});

	function dismiss() {
		if (warning) {
			warningDismissed = true;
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

{#if mounted && (warning ? !warningDismissed : !dismissed)}
	<div
		role="region"
		aria-label="Rewards change notice"
		class="border-b border-line text-sm {toneClasses[warning ? 'warn' : 'info']}"
	>
		<div class="container-page flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
			<p class="min-w-0 basis-full md:flex-1 md:basis-auto">
				{#if warning}
					{warningText(
						warning.contractId === null ? shortAddr(warning.address) : 'a staking contract',
						phase
					)}
					{warning.status.reasons.map(({ code }) => BLOCK_REWARD_REASON_SHORT[code]).join(', ')}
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
