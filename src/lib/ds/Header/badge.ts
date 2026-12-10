import type { freshness } from '$lib/stores/chainStatus';
import { comma } from '../format';

export function badgeText({
	status,
	round,
	seconds,
	variant
}: {
	status: ReturnType<typeof freshness>;
	round: number | null;
	seconds: number | null;
	variant: 'hero' | 'bar';
}): string {
	if (status.unavailable) return 'Block unavailable';
	if (status.tone === 'warn')
		return `! Stale chain - Block ${comma(round)} · ${comma(status.minutesOld)} min old`;
	if (round === null) return 'Checking chain…';
	if (variant === 'hero') return `Block ${comma(round)} live`;
	return `#${comma(round)} · ${comma(seconds)} s`;
}
