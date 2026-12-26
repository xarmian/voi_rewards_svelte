import algosdk from 'algosdk';
import { describe, expect, it } from 'vitest';
import {
	columnLabels,
	countColumns,
	guessColumns,
	payeesOf,
	readRecipientData
} from './recipientImport';

const [A, B] = Array.from({ length: 2 }, () => algosdk.generateAccount().addr.toString());
const json = (value: unknown) => readRecipientData(JSON.stringify(value));
const guess = (text: string) => guessColumns(readRecipientData(text));

describe('headers', () => {
	it('uses the first row as titles and keeps every other row', () => {
		const table = readRecipientData(`\n Wallet , Amount \n${A},1\nWallet,Amount\n${B},2\n`);
		expect(table.titles).toEqual(['Wallet', 'Amount']);
		expect(table.rows).toEqual([
			[A, '1'],
			['Wallet', 'Amount'],
			[B, '2']
		]);
	});

	it.each([
		['an address', `${A},wallet refund`],
		['a name', 'alice.voi,wallet refund'],
		['a mistyped address', `${A.slice(0, -1)},wallet refund`],
		['another kind of name', 'alice.algo,amount'],
		['a number', 'wallet one,5'],
		['a number in another notation', 'Bob Smith,"1,000"'],
		['an address broken by a space', `${A.slice(0, 30)} ${A.slice(30)},x`],
		['an address broken over two lines', `${A.slice(0, 30)}\n${A.slice(30)}`]
	])('keeps a first row with %s', (_, first) => {
		const table = readRecipientData(`${first}\n${B},x`);
		expect(table.titles).toEqual([]);
		expect(table.rows).toHaveLength(first.split('\n').length + 1);
	});

	it('labels columns by title, and by position where there is none or it repeats', () => {
		expect(columnLabels(readRecipientData(`address,,x,x\n${A},1,2,3,4`))).toEqual([
			'address',
			'Column 2',
			'x (column 3)',
			'x (column 4)',
			'Column 5'
		]);
	});
});

describe('text formats', () => {
	it.each([
		['comma', `${A},5,"Rent, May"\n${B},6,"She said ""hi"""`],
		['semicolon', `${A};5;"Rent, May"\n${B};6;"She said ""hi"""`],
		['tab', `${A}\t5\t"Rent, May"\r\n${B}\t6\t"She said ""hi"""`]
	])('reads quoted cells between %s marks', (_, text) => {
		expect(readRecipientData(text).rows).toEqual([
			[A, '5', 'Rent, May'],
			[B, '6', 'She said "hi"']
		]);
	});

	it('keeps amount and address in place after a quoted comma', () => {
		const table = readRecipientData(`note,address,amount\n"Rent, 7, May","${A}","5"`);
		expect(table.rows).toEqual([['Rent, 7, May', A, '5']]);
		expect(guessColumns(table)).toEqual({ address: 1, amount: 2, note: 0 });
	});

	it('reads a line break in a quoted cell, and a stray quote as plain text', () => {
		expect(readRecipientData(`${A},5,"two\nlines"\n${B},6,x`).rows).toEqual([
			[A, '5', 'two\nlines'],
			[B, '6', 'x']
		]);
		expect(readRecipientData(`${A},5,"open\n${B},6,5" pipe\n${A},7,"x"`).rows).toEqual([
			[A, '5', '"open'],
			[B, '6', '5" pipe'],
			[A, '7', 'x']
		]);
	});

	it('keeps an empty first cell in place', () => {
		const table = readRecipientData(`\n\tAddress\tAmount\tEmail\tNote\n1\t${A}\t50\tx@y.z\thi`);
		expect(table.titles).toEqual(['', 'Address', 'Amount', 'Email', 'Note']);
		expect(guessColumns(table)).toEqual({ address: 1, amount: 2, note: 4 });
		expect(readRecipientData(`\t${A}\t5\nBob\t${B}\t6`).rows).toEqual([
			['', A, '5'],
			['Bob', B, '6']
		]);
	});

	it('never hides a recipient inside a quoted cell', () => {
		const table = readRecipientData(`address,amount,note\n${A},5,"\n${B},6,"\n${A},7,x`);
		expect(table.rows).toEqual([
			[A, '5', '"'],
			[B, '6', '"'],
			[A, '7', 'x']
		]);
	});

	it('splits at the mark that sets the recipient apart', () => {
		expect(readRecipientData(`${A};1,5;x`).rows).toEqual([[A, '1,5', 'x']]);
		expect(readRecipientData(`address;amount\n${A};1,5`).rows).toEqual([[A, '1,5']]);
	});

	it('keeps empty cells of a Markdown table in place', () => {
		const table = readRecipientData(
			`| Address | Amount | Ref |\n| :-- | --- | --: |\n| ${A} | | 7 |\n| ${B} | 5 | a \\| b |`
		);
		expect(table).toEqual({
			titles: ['Address', 'Amount', 'Ref'],
			rows: [
				[A, '', '7'],
				[B, '5', 'a | b']
			]
		});
		expect(guessColumns(table).amount).toBe(1);
	});
});

describe('JSON', () => {
	it('builds the columns from the names over all objects', () => {
		const table = json([
			{ amount: '5', wallet: A },
			{ wallet: B, email: 'x@y.z', amount: 6 },
			{ email: 'q' }
		]);
		expect(table.titles).toEqual(['amount', 'wallet', 'email']);
		expect(table.rows).toEqual([
			['5', A, ''],
			['6', B, 'x@y.z'],
			['', '', 'q']
		]);
		expect(guessColumns(table)).toEqual({ address: 1, amount: 0, note: -1 });
	});

	it('keeps the positions of arrays of arrays', () => {
		expect(json([[A, 5, null], [B]]).rows).toEqual([[A, '5', ''], [B]]);
	});

	it('never reads a nested value as an address or an amount', () => {
		const table = json([{ address: [A], amount: [5], to: { address: B } }]);
		expect(guessColumns(table).amount).toBe(-1);
		for (let column = 0; column < countColumns(table); column++) {
			const lookup = { rows: table.rows, column, addresses: new Map(), pending: false };
			expect(payeesOf(table.rows, column, lookup)).toEqual([null]);
		}
	});

	it('keeps plain numbers exactly as the file writes them', () => {
		const table = readRecipientData(
			`[{"address":"${A}","amount":0.0000001},{"address":"${B}","amount":9007199254740993}]`
		);
		expect(table.rows.map((cells) => cells[1])).toEqual(['0.0000001', '9007199254740993']);
	});

	it('still reads { balances }, and keeps an entry without an account', () => {
		const table = json({
			balances: [{ accountId: A, balance: '7' }, { address: B }, { balance: 3 }]
		});
		expect(table.rows).toEqual([
			[A, '7'],
			[B, ''],
			['', '3']
		]);
		expect(guessColumns(table)).toEqual({ address: 0, amount: 1, note: -1 });
	});
});

describe('guessing the columns', () => {
	it.each(['ADDRESS', 'Wallet', 'account', 'accountId', 'Recipient', 'to'])(
		'prefers the address column titled %s when its cells fit',
		(title) => {
			expect(guess(`sender,${title},Amount\n${A},${B},5`).address).toBe(1);
			expect(guess(`sender,${title},Amount\n${A},nobody,5`).address).toBe(0);
		}
	);

	it('pays the receiving side of a transfer list', () => {
		expect(guess(`From address,To address,value\n${A},${B},5`)).toEqual({
			address: 1,
			amount: 2,
			note: -1
		});
	});

	it.each(['Destination', 'Payee', 'Winner', 'Holder', 'Prize goes here'])(
		'pays the column titled %s, not a sender or a contract',
		(title) => {
			for (const other of ['Sender address', 'From wallet', 'Contract address']) {
				expect(guess(`${title},${other},Amount\n${A},${B},5`).address).toBe(0);
				expect(guess(`${other},${title},Amount\n${B},${A},5`).address).toBe(1);
			}
		}
	);

	it('prefers the column titled amount, or else the only one with numbers', () => {
		expect(guess(`address,id,Amount\n${A},7,5`).amount).toBe(2);
		for (const title of ['value', 'BALANCE', 'reward']) {
			expect(guess(`address,${title},email\n${A},5,x`).amount).toBe(1);
		}
	});

	it('leaves the choice open between several titled numbers', () => {
		expect(guess(`address,reward,balance\n${A},5,100000`).amount).toBe(-1);
		expect(guess(`address,id,value\n${A},7,5`).amount).toBe(-1);
	});

	it('takes the first number when nothing is titled, in any notation', () => {
		expect(guess(`${A},x,1e3,0.5\n${B},y,0x10,.5`).amount).toBe(2);
		expect(guess(`${A},0,foo\n${B},0,bar`)).toEqual({ address: 0, amount: 1, note: -1 });
		expect(guess(`${A},-1,fee refund`)).toEqual({ address: 0, amount: 1, note: -1 });
	});

	it('does not pay another number when the amounts are empty or a memo is numeric', () => {
		for (const other of ['id', 'balance', 'value']) {
			expect(guess(`address,amount,${other}\n${A},,7`).amount).toBe(-1);
			expect(guess(`address,amount,${other}\n${A},TBD,7`).amount).toBe(-1);
		}
		expect(guess(`address,memo\n${A},12345`)).toEqual({ address: 0, amount: -1, note: 1 });
	});

	it.each(['note', 'Memo', 'MESSAGE'])('preselects a note column titled %s', (title) => {
		expect(guess(`address,amount,${title}\n${A},5,hi`).note).toBe(2);
	});

	it.each(['email', 'Private notes', 'reason'])('leaves the column %s private', (title) => {
		expect(guess(`address,amount,${title}\n${A},5,hi`).note).toBe(-1);
	});
});
