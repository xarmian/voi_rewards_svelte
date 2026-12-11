import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'svelte/compiler';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// The site is written in American English. This reads the text a visitor can see: string and
// template literals, Svelte markup and the Markdown pages. Comments, identifiers and prop names
// are not text, so they are not checked.

const root = fileURLToPath(new URL('../', import.meta.url));

/** Whole strings that keep their spelling. Never rename a stored or exported value for spelling. */
const ALLOWED_VALUES = new Set([
	// The export status, written to the CSV.
	'partial-cancelled',
	// A console line inside the claim code that WalletHoldings.test.ts holds to its original source.
	'User cancelled bulk claim process'
]);

const OUR =
	'(?:behavi|col|discol|endeav|fav|flav|harb|hon|dishon|hum|lab|neighb|od|rum|sav|vap|vig|rig)our';
const ISE =
	'(?:annual|apolog|author|capital|categor|central|custom|decentral|digit|emphas|final|general|initial|item|local|maxim|minim|modern|monet|neutral|normal|optim|organ|personal|priorit|real|recogn|serial|social|special|stabil|standard|summar|synchron|token|util|visual)is';
const DOUBLED = '(?:cancel|channel|fuel|label|level|model|signal|total|travel)l';
const BRITISH = new RegExp(
	`\\b(?:${[
		`(?:un)?${OUR}(?:s|ed|ing|ings|ite|ites|able|ably|al|ful|less|hood|hoods|ly)?`,
		`(?:un|re|de)?${ISE}(?:e|es|ed|er|ers|ing|ation|ations)`,
		`(?:un|re|mis)?${DOUBLED}(?:ed|er|ers|ing)`,
		'(?:anal|paral|catal)ys(?:e|ed|ing)',
		'(?:centre|fibre|litre|metre|kilometre|theatre)s?',
		'centred',
		'(?:defence|offence|licence|pretence)s?',
		'programmes?',
		'(?:catalogue|cheque|artefact|instalment|judgement|acknowledgement)s?',
		'grey(?:s|ed|ish)?',
		'(?:fulfil|enrol)(?:s|ment)?',
		'practis(?:e|es|ed|ing)',
		'mould(?:s|ed|ing|y)?',
		'whilst|amongst|learnt|spelt|ageing|aluminium|sceptical'
	].join('|')})\\b`,
	'gi'
);

type Piece = { text: string; line: number };

function scriptText(source: string): Piece[] {
	const file = ts.createSourceFile('file.ts', source, ts.ScriptTarget.Latest, true);
	const pieces: Piece[] = [];
	const visit = (node: ts.Node) => {
		if (
			ts.isStringLiteralLike(node) ||
			ts.isTemplateHead(node) ||
			ts.isTemplateMiddleOrTemplateTail(node)
		) {
			const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
			pieces.push({ text: node.text, line: line + 1 });
		}
		ts.forEachChild(node, visit);
	};
	visit(file);
	return pieces;
}

function svelteText(source: string): Piece[] {
	const { fragment, instance, module } = parse(source, { modern: true });
	const pieces: Piece[] = [];
	const add = (text: string, start: number) =>
		pieces.push({ text, line: source.slice(0, start).split('\n').length });
	const visit = (value: unknown) => {
		if (Array.isArray(value)) return value.forEach(visit);
		if (!value || typeof value !== 'object') return;
		const node = value as Record<string, unknown> & { start: number };
		if (node.type === 'Literal' && typeof node.value === 'string') add(node.value, node.start);
		else if (node.type === 'TemplateElement')
			add((node.value as { cooked: string | null }).cooked ?? '', node.start);
		else if (node.type === 'Text') add(node.data as string, node.start);
		for (const [key, child] of Object.entries(node)) {
			if (key !== 'leadingComments' && key !== 'trailingComments') visit(child);
		}
	};
	visit([fragment, instance, module]);
	return pieces;
}

function visibleText(file: string, source: string): Piece[] {
	if (file.endsWith('.svelte')) return svelteText(source);
	if (/\.(ts|js|mjs)$/.test(file)) return scriptText(source);
	return source.split('\n').map((text, index) => ({ text, line: index + 1 }));
}

function britishSpellings(file: string, source: string): string[] {
	// Most files hold no British spelling anywhere, comments included, and need no parsing.
	if (source.search(BRITISH) === -1) return [];
	return visibleText(file, source)
		.filter(({ text }) => !ALLOWED_VALUES.has(text))
		.flatMap(({ text, line }) =>
			Array.from(text.matchAll(BRITISH), ({ 0: word, index }) => {
				const above = text.slice(0, index).split('\n').length - 1;
				return `${file}:${line + above} ${word}`;
			})
		);
}

const files = execFileSync(
	'git',
	[
		'ls-files',
		'README.md',
		'scripts/faqData.mjs',
		'src/*.svelte',
		'src/*.ts',
		'src/*.js',
		'src/app.html',
		'src/lib/data/*.json',
		'static/*.md',
		'static/*.webmanifest',
		'supabase/functions/*.ts'
	],
	{ cwd: root, encoding: 'utf8' }
)
	.split('\n')
	.filter((file) => file && !/[._]test\.ts$/.test(file));

describe('American spelling', () => {
	it('reads the pages, the shared code, the FAQ and the edge functions', () => {
		expect(files).toEqual(
			expect.arrayContaining([
				'README.md',
				'src/app.html',
				'src/routes/(site)/about/+page.svelte',
				'src/lib/network/blockRewards.ts',
				'static/content/faq/what-is-voi.md',
				'supabase/functions/fetch-market-data/handler.ts'
			])
		);
	});

	it('no visible text uses a British spelling', () => {
		const found = files.flatMap((file) =>
			britishSpellings(file, readFileSync(`${root}${file}`, 'utf8'))
		);
		expect(found).toEqual([]);
	}, 30_000);
});

// A guard that cannot fail proves nothing: these feed it text that must and must not be caught.
describe('the spelling guard', () => {
	it.each([
		['a.svelte', '<p>Pick a\n colour</p>', 'a.svelte:2 colour'],
		['a.svelte', '<Button label="Favourites only" />', 'a.svelte:1 Favourites'],
		['a.svelte', "<p>{ok ? 'Cancelled' : ''}</p>", 'a.svelte:1 Cancelled'],
		[
			'a.svelte',
			'<script lang="ts">\nconst a: string = `${n} labelled`;\n</script>',
			'a.svelte:2 labelled'
		],
		['a.ts', "const a = 1;\nconst b = 'Annualised';", 'a.ts:2 Annualised'],
		['a.ts', 'const a = `${n} programmes, ${m} totalling ${k}`;', 'a.ts:1 programmes'],
		['a.md', '# Title\n\nThe licence', 'a.md:3 licence']
	])('%s: %s is reported', (file, source, expected) => {
		expect(britishSpellings(file, source)).toContain(expected);
	});

	it.each([
		['a.svelte', '<!-- the colour --><section aria-labelledby="x">Color</section>'],
		[
			'a.svelte',
			'<script>\n// favourite\nlet favourites = [];\n</script>\n<T favourite={favourites} />'
		],
		['a.svelte', '<p>Color</p><style>/* grey */ p { color: gray; }</style>'],
		['a.ts', "// behaviour\nconst cancelled = 'Canceled';"],
		['a.ts', "const status = 'partial-cancelled';"],
		['a.md', 'Exercise otherwise, promise, precise, four hours, controlled, programmed, analysis']
	])('%s: %s is allowed', (file, source) => {
		expect(britishSpellings(file, source)).toEqual([]);
	});
});
