const PAGE_SIZE = 1000;
const MAX_PAGES = 100;

/**
 * Reads every page of a Mimir list and returns all its rows.
 * Pages are cut by position, so a row can come twice when the list moves between two reads.
 * @param url Address of the list, with its filters
 * @param key Name of the array in the answer
 * @throws When any page cannot be read or the list does not end, so part of a list is never
 * mistaken for all of it
 */
export async function readAllPages<T>(
	url: string,
	key: string,
	fetchFn: typeof fetch = fetch
): Promise<T[]> {
	const pageUrl = new URL(url);
	pageUrl.searchParams.set('limit', String(PAGE_SIZE));
	const rows: T[] = [];
	for (let page = 0; page < MAX_PAGES; page++) {
		const response = await fetchFn(pageUrl.toString());
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		const data = await response.json();
		const pageRows = data?.[key];
		if (!Array.isArray(pageRows)) throw new Error(`Invalid response: no ${key} list`);
		for (const row of pageRows) rows.push(row);
		const next = data['next-token'];
		if (next == null || next === '' || pageRows.length === 0) return rows;
		pageUrl.searchParams.set('next-token', String(next));
	}
	throw new Error(`More than ${MAX_PAGES} pages of ${key}`);
}
