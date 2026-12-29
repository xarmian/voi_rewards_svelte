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

	it('reads an address inside a quoted note as part of the note', () => {
		const note = `For invoice\n${B}\n${B}, thanks`;
		expect(readRecipientData(`address,note\n${A},"${note}"`).rows).toEqual([[A, note]]);
	});

	it.each([
		[`${A},5,"\n${B},6,"`, true],
		[`team,address\nRed,${A}\n",${B}\n",${A}`, true],
		[`"Smith, Bob",${A},5,"\nAnn,${B},6,"`, true],
		[`address\tteam\n${A}\t"\n${B}\t"`, true],
		[`team\taddress\nRed\t${A}\n"\t${B}\n"\t${A}`, true],
		[`${A},5,"two\nlines"\n${B},6,x`, false],
		[`"Smith\nBob",${A},"Thanks, bob.voi"`, false]
	])('knows when a quoted cell may hide a row: %j', (text, hidden) => {
		expect(readRecipientData(text).mayHideRows).toBe(hidden);
	});

	it('splits at the mark that sets the recipient apart', () => {
		expect(readRecipientData(`${A};1,5;x`).rows).toEqual([[A, '1,5', 'x']]);
		expect(readRecipientData(`address;amount\n${A};1,5`).rows).toEqual([[A, '1,5']]);
	});

	it('keeps empty cells of a Markdown table in place', () => {
		const table = readRecipientData(
			`| Address | Amount | Ref |\n| :-- | --- | --: |\n| ${A} | | 7 |\n| ${B} | 5 | a \\| b |`
		);
		expect(table).toMatchObject({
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
		expect(guessColumns(table)).toEqual({ address: 0, amount: -1, note: -1 });
	});
});

describe('guessing the columns', () => {
	it('takes the only column with recipients, whatever its title', () => {
		for (const title of ['ADDRESS', 'Winner', 'wallet address', 'x']) {
			expect(guess(`name,${title},Amount\nBob,${A},5\nAnn,alice.voi,6`).address).toBe(1);
		}
		expect(guess(`address,amount,note\n${A},5,for alice.voi\n${A},5,alice.voi`).address).toBe(0);
	});

	it.each([
		`Winner,Address,Amount\nalice.voi,${A},5\nBob Smith,${B},6`,
		`Destination,Sender address,Amount\n${A},${B},5`,
		`From address,To address,Amount\n${A},${B},5`,
		`Contract address,Token holder,Amount\n${A},${B},5`,
		`${A},${B},5`
	])('leaves the choice open between several columns with recipients: %s', (text) => {
		expect(guess(text)).toEqual({ address: -1, amount: 2, note: -1 });
	});

	it.each(['Sender', 'From address', 'Contract'])('never picks the column titled %s', (title) => {
		expect(guess(`Recipient,${title},Amount\nalice.algo,${A},5`).address).toBe(-1);
	});

	it('takes the one column titled amount, or the number right of the address', () => {
		expect(guess(`address,id,Amount,email\n${A},7,5,x`).amount).toBe(2);
		expect(guess(`${A},"1,000",fee refund`)).toEqual({ address: 0, amount: 1, note: -1 });
	});

	it.each([
		`address,reward,staked amount\n${A},5,100000`,
		`address,amount (USD),amount (VOI)\n${A},5,100000`,
		`address,Telegram ID\n${A},123456789`,
		`1,${A},50\n2,${B},60`,
		`1,${A}\n2,${B}`,
		`1,${A},50 VOI\n2,${B},60 VOI`,
		`address,balance,reward\n${A},100000,5 VOI`,
		`address,balance,reward\n${A},100000,`,
		`address,amount,amount (VOI)\n${A},20,5000`,
		`address,prize place\n${A},1`,
		`address,balance,airdrop\n${A},100000,5 VOI`,
		`address,balance\n${A},100000`,
		`address,amount\n${A},1,000\n${B},500`
	])('leaves the choice open for an unclear number: %s', (text) => {
		expect(guess(text).amount).toBe(-1);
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

	it('leaves the recipient open when only a note names somebody', () => {
		expect(guess('Note,Address,Amount\nbob.voi,,5').address).toBe(-1);
		expect(guess(`Memo,Address,Amount\n${A},broken,5`).address).toBe(-1);
		for (const title of ['Notes', 'Comment', 'Public note', 'Reason']) {
			expect(guess(`Address,Amount,${title}\nbroken,5,bob.voi`).address).toBe(-1);
		}
	});

	it('never passes over a column titled address for another one', () => {
		expect(guess(`address,amount,referrer\nbob.algo,5,${A}`).address).toBe(-1);
		expect(guess('Wallet,Amount,Details\nbroken,5,bob.voi').address).toBe(-1);
	});

	it.each([
		'address,amount,email,note\nalice.voi,1,000,ann@example.com,thanks',
		'address,amount,note\nalice.voi,1,000,',
		'address,amount,note\nbroken,5,thanks,bob.voi',
		'amount,sender,address\n1,000,bob.voi,broken',
		'address,amount,email,note\nalice.voi,1,000,ann@example.com',
		'address,amount,note,\nalice.voi,1,000,thanks',
		'address,amount,note\nalice.voi,1,000 VOI'
	])('chooses nothing when a comma may have cut a row: %s', (text) => {
		expect(guess(text)).toEqual({ address: -1, amount: -1, note: -1 });
	});

	it('still chooses when numbers side by side can not come from a cut', () => {
		const chosen = { address: 0, amount: 1, note: -1 };
		expect(guess(`address\tamount\tid\n${A}\t5\t100`)).toEqual(chosen);
		expect(guess(`address,amount,id\n${A},5,42`)).toEqual(chosen);
		expect(guess(`"address","amount","id"\n"${A}","5","100"`)).toEqual(chosen);
		expect(guess(`address;amount\n${A};5;\n${B};6;`)).toEqual(chosen);
	});

	it.each(['email', 'Private notes', 'reason'])('leaves the column %s private', (title) => {
		expect(guess(`address,amount,${title}\n${A},5,hi`).note).toBe(-1);
	});
});
