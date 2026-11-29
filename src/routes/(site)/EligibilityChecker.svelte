<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { page } from '$app/state';
	import { isValidAddress } from 'algosdk';
	import { Card } from '$lib/ds/Card';
	import { Button } from '$lib/ds/Button';
	import { InlineAlert } from '$lib/ds/InlineAlert';
	import { BlockRewardStatusPill } from '$lib/ds/BlockRewardStatusPill';
	import { comma, shortAddr } from '$lib/ds/format';
	import { BALANCE_RANGE, BALANCE_RULE, transitionPhase } from '$lib/rewards/transition';
	import { checkEligibility, type EligibilityCheck } from '$lib/wallet/eligibilityCheck';

	let address = $state('');
	let now = $state(Date.now());
	let checkState = $state<'idle' | 'loading' | 'error' | 'result'>('idle');
	let invalid = $state(false);
	let result = $state.raw<EligibilityCheck | null>(null);
	let eligibilityCount = $state<{ eligibleInBand: number; inBand: number } | null>(null);
	let generation = 0;
	const title = $derived(
		transitionPhase(now) === 'before'
			? 'Will your account keep earning after December 8?'
			: 'Is your account earning real-time rewards?'
	);

	async function check() {
		const requested = address.trim();
		const current = ++generation;
		invalid = !isValidAddress(requested);
		result = null;
		if (invalid) {
			checkState = 'idle';
			return;
		}
		address = requested;
		checkState = 'loading';
		try {
			const checked = await checkEligibility(requested);
			if (current !== generation) return;
			result = checked;
			checkState = 'result';
		} catch {
			if (current === generation) checkState = 'error';
		}
	}

	// The banner links here with ?address=; on the home page that navigation keeps this component
	// mounted, so the prefill follows the URL rather than running once on mount.
	let prefilled: string | null = null;
	$effect(() => {
		const pasted = page.url.searchParams.get('address');
		if (!pasted || pasted === prefilled || !isValidAddress(pasted)) return;
		prefilled = pasted;
		untrack(() => {
			address = pasted;
			void check();
		});
	});

	onMount(() => {
		void fetch('/api/eligibility-count')
			.then(async (response) => {
				if (response.ok) eligibilityCount = await response.json();
			})
			.catch(() => {
				// The progress figure is optional; keep the checker usable if it is unavailable.
			});
		const timer = setInterval(() => {
			now = Date.now();
		}, 60000);
		return () => {
			clearInterval(timer);
			generation++;
		};
	});
</script>

<Card id="check-eligibility" {title}>
	<p class="text-sm text-ink-muted">{BALANCE_RULE}</p>
	{#if eligibilityCount}
		<p class="mt-2 text-sm text-ink-muted">
			{comma(eligibilityCount.eligibleInBand)} of {comma(eligibilityCount.inBand)} online accounts holding
			{BALANCE_RANGE} have registered with the 2 VOI incentive fee.
		</p>
	{/if}
	<form
		class="mt-4 flex flex-wrap items-end gap-3"
		onsubmit={(event) => {
			event.preventDefault();
			void check();
		}}
	>
		<div class="min-w-0 flex-1 basis-full sm:basis-auto">
			<label for="eligibility-address" class="mb-1 block text-sm font-bold">Voi address</label>
			<input
				id="eligibility-address"
				type="text"
				bind:value={address}
				maxlength="58"
				autocomplete="off"
				autocapitalize="off"
				spellcheck="false"
				aria-invalid={invalid}
				aria-describedby={invalid ? 'eligibility-address-error' : undefined}
				class="min-h-11 w-full rounded-ds-sm border border-line bg-surface px-3 py-2 text-sm text-ink"
			/>
		</div>
		<Button type="submit" disabled={checkState === 'loading'}>Check</Button>
	</form>
	{#if invalid}<p
			id="eligibility-address-error"
			role="alert"
			class="mt-2 rounded-ds-sm bg-danger-soft p-3 text-sm text-danger"
		>
			Enter a valid 58-character Voi address.
		</p>{/if}
	<div
		class="mt-4"
		tabindex="-1"
		role="region"
		aria-label="Eligibility results"
		aria-busy={checkState === 'loading'}
	>
		{#if checkState === 'loading'}
			<p role="status" class="text-sm text-ink-muted">Checking account eligibility…</p>
		{:else if checkState === 'error'}
			<InlineAlert message="Couldn't check this account right now." onretry={() => void check()} />
		{:else if result}
			<div class="space-y-6">
				{#each result.accounts as account (account.address)}
					<section
						class="min-w-0"
						aria-label={account.contractId === null
							? `Account ${shortAddr(account.address)}`
							: `Staking contract ${account.contractId}`}
					>
						<div class="mb-3 flex flex-wrap items-center gap-3">
							<h3 class="font-bold">
								{account.contractId === null
									? `Account ${shortAddr(account.address)}`
									: `Staking contract ${account.contractId}`}
							</h3>
							<BlockRewardStatusPill status={account.status} />
						</div>
						<ul class="space-y-3">
							{#each account.lines as line (line.key)}
								<li class="flex items-start gap-3 text-sm">
									<span
										class="w-4 shrink-0 text-center font-bold {line.ok === null
											? 'text-ink-muted'
											: line.ok
												? 'text-ok'
												: 'text-danger'}"
										><span aria-hidden="true">{line.ok === null ? '–' : line.ok ? '✓' : '✗'}</span
										><span class="sr-only"
											>{line.ok === null ? 'Unknown' : line.ok ? 'Passed' : 'Failed'}</span
										></span
									>
									<div class="min-w-0">
										<p class="font-bold">{line.label}</p>
										<p class="text-ink-muted">{line.detail}</p>
										{#if line.fix}<a href={line.fix.href} class="text-accent underline"
												>{line.fix.text}</a
											>{/if}
									</div>
								</li>
							{/each}
						</ul>
					</section>
				{/each}
			</div>
			{#if result.contracts === 'unavailable'}<p class="mt-4 text-sm text-ink-muted">
					Staking contracts couldn't be loaded; check them from the wallet page.
				</p>{/if}
		{/if}
	</div>
</Card>
