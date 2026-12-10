import { finite } from '$lib/home/headline';
import { boundedRead } from './read';

export const record = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === 'object' && !Array.isArray(value);
export function count(value: unknown): number {
	const number = finite(value);
	if (number === null || !Number.isSafeInteger(number) || number < 0)
		throw new Error('Invalid block count');
	return number;
}
export async function json(url: string, force = false): Promise<unknown> {
	return boundedRead(
		fetch(url, { cache: force ? 'no-store' : 'default', signal: AbortSignal.timeout(15000) }).then(
			async (response) => {
				if (!response.ok) throw new Error(`Request failed: HTTP ${response.status}`);
				const result: unknown = await response.json();
				if (record(result) && 'error' in result) throw new Error('Source unavailable');
				return result;
			}
		)
	);
}
