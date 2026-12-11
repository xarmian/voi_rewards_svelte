import { createReadSource, type Source } from '$lib/wallet/read';
import { loadEligibility, type Eligibility } from './eligibility';

/** Reward eligibility for a component, read in the browser; the server render stays loading. */
export function createEligibilitySource(load = loadEligibility) {
	let source = $state.raw<Source<Eligibility>>({ state: 'loading' });
	const reader = createReadSource(
		(_, force) => load(force),
		(result) => (source = result)
	);
	$effect(() => {
		void reader.load('eligibility');
		return () => reader.dispose();
	});
	return {
		get source() {
			return source;
		},
		retry() {
			void reader.load('eligibility', true);
		}
	};
}
