import algosdk from 'algosdk';
import { isDecimalAmount, isNumericCell } from '$lib/chain/sendAmounts';
import { zeroAddress } from './arc200Holders';

/** Rows of an imported file. `titles` is empty when the file has no header. */
export interface ImportTable {
	titles: string[];
	rows: string[][];
}

/** Answers for the .voi names of one column of one set of rows. */
export interface NameLookup {
	rows: string[][];
	column: number;
	addresses: ReadonlyMap<string, string>;
	pending: boolean;
}

function isPlainAddress(cell: string): boolean {
	return /^[A-Z2-7]{58}$/.test(cell) && algosdk.isValidAddress(cell);
}

/** The lookup key of a .voi name, or null when the cell is something else. */
export function voiName(cell = ''): string | null {
	return /^[^\s,/]+\.voi$/i.test(cell) ? cell.toLowerCase() : null;
}

export function isRecipientCell(cell = ''): boolean {
	return isPlainAddress(cell) || voiName(cell) !== null;
}

/** The only place that decides who each row pays. Null means the row has no recipient. */
export function payeesOf(rows: string[][], column: number, lookup: NameLookup): (string | null)[] {
	const current = lookup.rows === rows && lookup.column === column;
	return rows.map((cells) => {
		const cell = cells[column] ?? '';
		if (isPlainAddress(cell)) return cell;
		const name = voiName(cell);
		return (name !== null && current && lookup.addresses.get(name)) || null;
	});
}

/** The amount a cell pays, or an empty string when it is not a usable amount. */
export function amountOf(cell = ''): string {
	return isDecimalAmount(cell) ? cell.trim() : '';
}

/** The distinct .voi names in a column. */
export function namesInColumn(rows: string[][], column: number): string[] {
	const names = rows.map((cells) => voiName(cells[column])).filter((name) => name !== null);
	return [...new Set(names)];
}

export async function fetchNameAddresses(names: string[]): Promise<Map<string, string>> {
	const response = await fetch(
		`https://api.envoi.sh/api/address/${names.map(encodeURIComponent).join(',')}`
	);
	if (!response.ok) throw new Error('Failed to resolve .voi names');
	const data: { results: { address: string; name: string }[] } = await response.json();
	const addresses = new Map<string, string>();
	const conflicts = new Set<string>();
	for (const { name, address } of data.results) {
		const key = String(name).toLowerCase();
		// A name without an owner can come back as the zero address, which nobody can spend from.
		if (!isPlainAddress(String(address)) || address === zeroAddress) continue;
		if (addresses.has(key) && addresses.get(key) !== address) conflicts.add(key);
		addresses.set(key, address);
	}
	conflicts.forEach((key) => addresses.delete(key));
	return addresses;
}

// --- Reading a file ---

/** A header has no recipient, no number and nothing that looks like a mistyped or broken address. */
function isHeader(cells: string[]): boolean {
	return cells.every(
		(cell) =>
			!isRecipientCell(cell) &&
			!looksNumeric(cell) &&
			!/^\S{40,}$|\.algo$/i.test(cell) &&
			!/[A-Z2-7]{20,}/.test(cell)
	);
}

function withHeader(rows: string[][]): ImportTable {
	return rows.length > 0 && isHeader(rows[0])
		? { titles: rows[0], rows: rows.slice(1) }
		: { titles: [], rows };
}

function jsonCell(value: unknown): string {
	if (value === null || value === undefined) return '';
	// Nested values stay visible as JSON, so ["ADDRESS"] or [5] never reads as an address or amount.
	return typeof value === 'object' ? JSON.stringify(value) : String(value).trim();
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Keep plain numbers as written: 0.0000001 and long integers change when read as a float. */
function parseJson(content: string): unknown {
	const asWritten = (_key: string, value: unknown, context?: { source?: string }) =>
		typeof value === 'number' && context?.source && /^-?\d+(\.\d+)?$/.test(context.source)
			? context.source
			: value;
	return JSON.parse(content, asWritten);
}

function readJson(data: unknown): ImportTable | null {
	if (isJsonObject(data) && Array.isArray(data.balances)) {
		return {
			titles: ['Address', 'Balance'],
			rows: data.balances.map((entry) =>
				isJsonObject(entry)
					? [jsonCell(entry.accountId || entry.address), jsonCell(entry.balance)]
					: [jsonCell(entry), '']
			)
		};
	}
	if (!Array.isArray(data)) return null;
	const objects = data.filter(isJsonObject);
	if (objects.length === 0) {
		return withHeader(
			data.map((entry) => (Array.isArray(entry) ? entry.map(jsonCell) : [jsonCell(entry)]))
		);
	}
	const names = [...new Set(objects.flatMap((entry) => Object.keys(entry)))];
	return {
		titles: names,
		rows: data.map((entry) =>
			isJsonObject(entry)
				? names.map((name) => (Object.hasOwn(entry, name) ? jsonCell(entry[name]) : ''))
				: [jsonCell(entry)]
		)
	};
}

/** Cut text at any of the `at` characters, except inside a quoted cell. A quote opens only at the
 * start of a cell and must close at the end of one; any other quote is plain text. */
function cut(text: string, separators: string, at: string): string[] {
	const quoted = new RegExp(
		`[^\\S\\n${separators}]*"[^"]*(?:""[^"]*)*"[^\\S\\n${separators}]*(?=[\\n${separators}]|$)`,
		'y'
	);
	const pieces: string[] = [];
	let start = 0;
	let cellStart = true;
	for (let i = 0; i < text.length; i++) {
		if (cellStart) {
			quoted.lastIndex = i;
			if (quoted.test(text)) i = quoted.lastIndex;
			if (i >= text.length) break;
		}
		cellStart = text[i] === '\n' || separators.includes(text[i]);
		if (at.includes(text[i])) {
			pieces.push(text.slice(start, i));
			start = i + 1;
		}
	}
	pieces.push(text.slice(start));
	return pieces;
}

function splitCells(record: string, delimiter: string): string[] {
	return cut(record, delimiter, delimiter).map((piece) => {
		const cell = piece.trim();
		const quoted = cell.match(/^"([^"]*(?:""[^"]*)*)"$/);
		return quoted ? quoted[1].replaceAll('""', '"').trim() : cell;
	});
}

function delimiterOf(record: string): string | undefined {
	const present = ['\t', ',', ';'].filter((mark) => cut(record, mark, mark).length > 1);
	// "ADDRESS;1,5" holds both marks; the one that sets the recipient apart is the delimiter.
	return present.find((mark) => splitCells(record, mark).some(isRecipientCell)) ?? present[0];
}

function readText(content: string): ImportTable {
	// Only blank lines go from the start: a tab there is an empty first cell.
	const text = content
		.replace(/^\uFEFF/, '')
		.replace(/\r\n?/g, '\n')
		.replace(/^\s*\n/, '')
		.trimEnd();
	const lines = text.split('\n');
	const isMarkdown = lines.some((line) => line.trim().startsWith('|'));
	const quoted = cut(text, '\t,;\n', '\n');
	// Two stray quotes, such as ditto marks, must not hide the rows between them in one cell.
	const hidesRows = quoted.some(
		(record) =>
			record.includes('\n') &&
			record
				.split('\n')
				.slice(1)
				.some((line) => line.split(/[\t,;]/).some((cell) => isRecipientCell(cell.trim())))
	);
	const records = (isMarkdown || hidesRows ? lines : quoted).filter(
		(record) => record.trim() && !/^[-=+|:\s]*[-=][-=+|:\s]*$/.test(record)
	);

	const fileDelimiter = records.map(delimiterOf).find((mark) => mark !== undefined);
	const rows = records.map((record) => {
		if (isMarkdown) {
			return record
				.trim()
				.replaceAll('\\|', '\0')
				.replace(/^\||\|$/g, '')
				.split('|')
				.map((cell) => cell.replaceAll('\0', '|').trim());
		}
		const cells = splitCells(record, fileDelimiter ?? ',');
		const ownDelimiter = cells.length === 1 ? delimiterOf(record) : undefined;
		return ownDelimiter ? splitCells(record, ownDelimiter) : cells;
	});
	return withHeader(rows.filter((cells) => cells.some((cell) => cell !== '')));
}

export function readRecipientData(content: string): ImportTable {
	let json: unknown;
	try {
		json = parseJson(content.trim());
	} catch {
		return readText(content);
	}
	return readJson(json) ?? readText(content);
}

// --- Choosing the columns ---

export function countColumns({ titles, rows }: ImportTable): number {
	return rows.reduce((most, cells) => Math.max(most, cells.length), titles.length);
}

/** One label per column: the file's own title, or its position when there is none. */
export function columnLabels(table: ImportTable): string[] {
	return Array.from({ length: countColumns(table) }, (_, i) => {
		const title = table.titles[i];
		if (!title) return `Column ${i + 1}`;
		const repeated = table.titles.filter((other) => other === title).length > 1;
		return repeated ? `${title} (column ${i + 1})` : title;
	});
}

// In order of preference: a file with "from address" and "to address" pays the second.
const ADDRESS_TITLES = [
	...['recipient', 'to', 'destination', 'receiver', 'payee', 'winner', 'holder'],
	...['address', 'wallet', 'account', 'accountid']
];
// An address under one of these is not who gets paid, unless the file has no other.
const OTHER_PARTY = ['from', 'sender', 'source', 'payer', 'contract', 'token'];
const NOTE_TITLES = ['note', 'memo', 'message'];

function titleWords(title = ''): string[] {
	return title
		.replace(/([a-z])([A-Z])/g, '$1 $2')
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean);
}

/** Numbers in any notation, so an amount column with "1,000" is still found and its cells flagged. */
function looksNumeric(cell = ''): boolean {
	return isNumericCell(cell) || (/^[-+]?[\d.,' ]+$/.test(cell) && /\d/.test(cell));
}

/** Guess the columns; -1 means none. A note is public, so only its title can select one. */
export function guessColumns(table: ImportTable): {
	address: number;
	amount: number;
	note: number;
} {
	const { titles, rows } = table;
	const columns = Array.from({ length: countColumns(table) }, (_, i) => i);
	const holds = (i: number, test: (cell?: string) => boolean) =>
		rows.some((cells) => test(cells[i]));
	const byTitle = (wanted: string[], fits: (i: number) => boolean) => {
		for (const word of wanted) {
			const found =
				columns.find((i) => titles[i]?.toLowerCase() === word && fits(i)) ??
				columns.find((i) => titleWords(titles[i]).includes(word) && fits(i));
			if (found !== undefined) return found;
		}
	};

	const isPayee = (i: number) => !titleWords(titles[i]).some((word) => OTHER_PARTY.includes(word));
	const address =
		byTitle(ADDRESS_TITLES, (i) => isPayee(i) && holds(i, isRecipientCell)) ??
		columns.find((i) => isPayee(i) && holds(i, (cell = '') => isPlainAddress(cell))) ??
		columns.find((i) => isPayee(i) && holds(i, isRecipientCell)) ??
		columns.find((i) => holds(i, isRecipientCell)) ??
		0;
	const isNote = (i: number) => NOTE_TITLES.includes(titles[i]?.toLowerCase());
	const free = (i: number) => i !== address && !isNote(i);
	const numbers = columns.filter((i) => free(i) && holds(i, looksNumeric));
	// A file that names its amounts but leaves them empty must not pay some other number instead,
	// and between several other titles only the person knows which number to pay.
	const named = columns.some((i) => free(i) && titleWords(titles[i]).includes('amount'));
	const guessed = titles.length > 0 ? (numbers.length === 1 ? numbers[0] : undefined) : numbers[0];
	const amount =
		byTitle(['amount'], (i) => numbers.includes(i)) ?? (named ? undefined : guessed) ?? -1;
	const note = columns.find((i) => i !== address && isNote(i)) ?? -1;
	return { address, amount, note };
}
