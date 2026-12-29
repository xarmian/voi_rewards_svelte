import algosdk from 'algosdk';
import { isDecimalAmount, isNumericCell } from '$lib/chain/sendAmounts';
import { zeroAddress } from './arc200Holders';

/** Rows of an imported file. `titles` is empty when the file has no header. */
export interface ImportTable {
	titles: string[];
	rows: string[][];
	/** A quoted cell over several lines has an address in it, so it may have swallowed other rows. */
	mayHideRows?: boolean;
	/** Commas set the cells apart, so a comma inside a value without quotes cuts it in two. */
	commas?: boolean;
	/** Two cells side by side read as one number without quotes, such as 1 and 000. */
	splitNumber?: boolean;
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

/** Looks at the text as written: a number in quotes, or after a comma and a space, was not cut. */
function hasSplitNumber(record: string): boolean {
	const pieces = cut(record, ',', ',');
	return pieces.some(
		(piece, i) =>
			/^\s*\$?[1-9]\d{0,2}$/.test(piece) &&
			/^\d{3}(\.\d+)?(\s*[a-z$]+)?\s*$/i.test(pieces[i + 1] ?? '')
	);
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
	const records = (isMarkdown ? lines : cut(text, '\t,;\n', '\n')).filter(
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
	// Two stray quotes, such as ditto marks, read as one long cell.
	const mayHideRows = records.some((record) =>
		cut(record, '\t,;', '\t,;').some(
			(cell) => cell.includes('\n') && cell.split(/[\s,;"]+/).some(isRecipientCell)
		)
	);
	const commas = !isMarkdown && fileDelimiter === ',';
	return {
		...withHeader(rows.filter((cells) => cells.some((cell) => cell !== ''))),
		mayHideRows,
		commas,
		splitNumber: commas && records.some(hasSplitNumber)
	};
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

// An address under one of these is not the one that gets paid.
const OTHER_PARTY = ['from', 'sender', 'source', 'payer', 'contract', 'token'];
const PAYEE = ['address', 'addr', 'wallet', 'recipient', 'account'];
const NOTE_TITLES = ['note', 'memo', 'message'];
// Nor is one under any of these, which is wider than the titles that select the public note.
const REMARK = [
	...NOTE_TITLES,
	...['notes', 'memos', 'messages', 'comment', 'comments', 'remark', 'remarks'],
	...['description', 'reason']
];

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

/**
 * A comma without quotes, as in 1,000, may have cut a cell in two, so the cells after it are under
 * the wrong titles. It shows as more cells than titles, or, when the row left out its last cell, as
 * two cells that read as one number. Without commas, an empty cell too many is only a mark at the
 * end of the row.
 */
export function mayBeCut({ titles, rows, commas, splitNumber }: ImportTable): boolean {
	if (titles.length === 0) return false;
	return (
		splitNumber === true ||
		rows.some((cells) => cells.slice(titles.length).some((cell) => commas || cell !== ''))
	);
}

/**
 * Find the columns; -1 means none. A payment can't be undone, so a column is only chosen when no
 * other could be meant. A note is public, so only its title can select one.
 */
export function guessColumns(table: ImportTable): {
	address: number;
	amount: number;
	note: number;
} {
	const { titles, rows } = table;
	const isNote = (i: number) => NOTE_TITLES.includes(titles[i]?.toLowerCase());
	const columns = Array.from({ length: countColumns(table) }, (_, i) => i);
	const holding = (test: (cell?: string) => boolean) =>
		columns.filter((i) => !isNote(i) && rows.some((cells) => test(cells[i])));

	const hasWord = (i: number, words: string[]) =>
		titleWords(titles[i]).some((word) => words.includes(word));

	const recipients = holding(isRecipientCell);
	const isCut = mayBeCut(table);
	// The column titled address may hold only mistyped ones; another column is not to be paid instead.
	const isPassedOver = columns.some((i) => hasWord(i, PAYEE)) && !hasWord(recipients[0], PAYEE);
	const unclear =
		isCut ||
		isPassedOver ||
		recipients.length > 1 ||
		recipients.some((i) => hasWord(i, [...OTHER_PARTY, ...REMARK]));
	const address = unclear ? -1 : (recipients[0] ?? -1);

	const numbers = holding(looksNumeric).filter((i) => i !== address);
	// Only a column titled amount is surely what to pay: a balance or an ID is a number too.
	const titled = columns.filter((i) => i !== address && !isNote(i) && hasWord(i, ['amount']));
	const [candidate, ...others] = titles.length > 0 ? titled : numbers;
	const isAmount =
		others.length === 0 &&
		!isCut &&
		numbers.includes(candidate) &&
		(titles.length > 0
			? titles[candidate].toLowerCase() === 'amount'
			: // A number before the address is more likely the number of the row.
				candidate === recipients.at(-1)! + 1);
	const amount = isAmount ? candidate : -1;
	const note = isCut ? -1 : (columns.find((i) => i !== address && isNote(i)) ?? -1);
	return { address, amount, note };
}
