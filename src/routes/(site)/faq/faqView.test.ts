import { describe, expect, it } from 'vitest';
import { faqData, type FAQItem } from '$lib/faqData';
import faqRaw from '$lib/faqData.json';
import {
	copyUrl,
	filterGroups,
	plainText,
	resolveHash,
	slugify,
	visibleAfterResolve
} from './faqView';

const flatten = (groups: Record<string, FAQItem[]>) => Object.values(groups).flat();
const examples: FAQItem[] = [
	{
		question: 'Running a Node?',
		anchor: 'running-a-node-',
		answer: 'Use a FAST machine.',
		category: 'Nodes',
		sort: 1
	},
	{
		question: 'Wallet setup?',
		anchor: 'wallet-setup-',
		answer: 'Keep your recovery phrase safe.',
		category: 'Wallets',
		sort: 2
	},
	{
		question: 'Node costs?',
		anchor: 'node-costs-',
		answer: 'Check hosting prices.',
		category: 'Nodes',
		sort: 3
	}
];

describe('legacy slugs and hash resolution', () => {
	it.each([
		[
			'Can **Locked** or Non-vested Voi tokens earn epoch rewards?',
			'can-locked-or-non-vested-voi-tokens-earn-epoch-rewards-'
		],
		['How do I create a Voi Account?', 'how-do-i-create-a-voi-account-'],
		['How can I obtain **VOI** tokens?', 'how-can-i-obtain-voi-tokens-'],
		['How do I get started running a node?', 'how-do-i-get-started-running-a-node-'],
		[
			"I'm a developer. How can I build on Voi Network?",
			'i-m-a-developer-how-can-i-build-on-voi-network-'
		]
	])('preserves the hand-computed legacy slug for %s', (question, expected) => {
		// The anchor is fixed by the source question, whichever question text is shown.
		const raw = faqRaw.find((entry) => entry.anchor === expected);
		expect(raw?.question).toBe(question);
		expect(slugify(raw!.question)).toBe(raw!.anchor);
		expect(expected.endsWith('-')).toBe(true);
		const item = faqData.find((entry) => entry.anchor === expected);
		expect(item).toBeDefined();
		expect(resolveHash(faqData, `#${expected}`)).toBe(item);
	});

	it('resolves every real legacy hash to exactly its original question without collisions', () => {
		expect(faqRaw).toHaveLength(faqData.length);
		expect(new Set(faqRaw.map((raw) => raw.anchor)).size).toBe(faqRaw.length);
		for (const raw of faqRaw) {
			expect(slugify(raw.question)).toBe(raw.anchor);
			const item = faqData.find((candidate) => candidate.anchor === raw.anchor)!;
			expect(faqData.filter((candidate) => candidate.anchor === raw.anchor)).toEqual([item]);
			expect(resolveHash(faqData, `#${raw.anchor}`)).toBe(item);
		}
	});

	it('decodes a percent-encoded legitimate slug before resolving', () => {
		const item = faqData[0];
		const encoded = [...item.anchor].map((c) => `%${c.charCodeAt(0).toString(16)}`).join('');
		expect(resolveHash(faqData, `#${encoded}`)).toBe(item);
	});

	it.each(['#no-such-question', '', '#', '#%broken'])('returns null for %s', (hash) => {
		expect(resolveHash(faqData, hash)).toBeNull();
	});
});

describe('filterGroups', () => {
	it('preserves all existing questions and their categories when filters are clear', () => {
		const groups = filterGroups(faqData, 'All', '');
		const items = flatten(groups);
		expect(items).toHaveLength(faqData.length);
		expect(new Set(items.map((item) => item.question))).toEqual(
			new Set(faqData.map((item) => item.question))
		);
		expect(Object.keys(groups)).toEqual([...new Set(faqData.map((item) => item.category))]);
		for (const [category, group] of Object.entries(groups)) {
			expect(group).toEqual(faqData.filter((item) => item.category === category));
		}
	});

	it('selects a category while preserving order', () => {
		expect(flatten(filterGroups(examples, 'Nodes', ''))).toEqual([examples[0], examples[2]]);
	});

	it('matches question text case-insensitively', () => {
		expect(flatten(filterGroups(examples, 'All', 'RUNNING'))).toEqual([examples[0]]);
	});

	it('matches answer text case-insensitively and combines with the category', () => {
		expect(flatten(filterGroups(examples, 'Nodes', 'fast'))).toEqual([examples[0]]);
		expect(filterGroups(examples, 'Wallets', 'FAST')).toEqual({});
	});

	it('returns no groups for no match and restores the full list on clearing', () => {
		expect(filterGroups(faqData, 'All', 'no-such-faq-xyz')).toEqual({});
		expect(flatten(filterGroups(faqData, 'All', ''))).toHaveLength(faqData.length);
	});
});

describe('visibleAfterResolve', () => {
	it.each([
		{ category: 'Wallets', query: '' },
		{ category: 'All', query: 'recovery' },
		{ category: 'Wallets', query: 'recovery' }
	])('clears filters that hide the target: %j', (filters) => {
		expect(visibleAfterResolve(examples, '#running-a-node-', filters)).toEqual({
			faq: examples[0],
			category: 'All',
			query: ''
		});
	});

	it('keeps filters that already show the target', () => {
		expect(
			visibleAfterResolve(examples, '#running-a-node-', { category: 'Nodes', query: 'FAST' })
		).toEqual({
			faq: examples[0],
			category: 'Nodes',
			query: 'FAST'
		});
	});

	it('clears filters for an unknown hash so the full category list remains available', () => {
		expect(
			visibleAfterResolve(examples, '#missing', { category: 'Wallets', query: 'hidden' })
		).toEqual({
			faq: null,
			category: 'All',
			query: ''
		});
	});
});

it('copies the full URL with the legacy slug', () => {
	for (const { anchor } of faqData) {
		expect(copyUrl('https://example.test', '/faq', anchor)).toBe(
			`https://example.test/faq#${anchor}`
		);
	}
});

describe('plainText', () => {
	it.each([
		[
			'Can **Locked** or Non-vested Voi tokens earn epoch rewards?',
			'Can Locked or Non-vested Voi tokens earn epoch rewards?'
		],
		['__bold__ text', 'bold text'],
		['See [the docs](https://example.test/a_b) now', 'See the docs now'],
		['## Heading\n\n- one\n- two\n1. three', 'Heading one two three'],
		['> quoted\n* star\n+ plus\n###### deep', 'quoted star plus deep'],
		['keep snake_case and 2 * 3', 'keep snake_case and 2 * 3'],
		['*soft* and _soft_ and `code`', 'soft and soft and code'],
		['![logo](x.png) text', 'logo text'],
		['  \n\n  first line  \n\n\n  second\tline  \n\n', 'first line second line']
	])('turns %j into %j', (input, expected) => {
		expect(plainText(input)).toBe(expected);
	});
});
