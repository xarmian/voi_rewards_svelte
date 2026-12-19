import type { Reroute } from '@sveltejs/kit';
import { legacyApiReroute } from '$lib/legacyApiHost';

export const reroute: Reroute = ({ url }) => legacyApiReroute(url);
