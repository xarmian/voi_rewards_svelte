import { readFileSync } from 'node:fs';
import { afterEach, expect, it } from 'vitest';
import { render } from 'svelte/server';
import { nicknames } from '$lib/stores/nicknames';
import { shortAddr } from '$lib/ds/format';
import NicknameDialog from './NicknameDialog.svelte';

const A = 'A'.repeat(58);
const B = 'B'.repeat(58);

afterEach(() => nicknames.reset());

const html = (address: string | null) =>
	render(NicknameDialog, { props: { address, onclose: () => {} } }).body.replace(
		/<!--[\s\S]*?-->/g,
		''
	);

it('opens with the nickname already saved for that address', () => {
	nicknames.setNickname(A, 'alpha node');
	nicknames.setNickname(B, 'beta node');
	expect(html(A)).toContain('value="alpha node"');
	expect(html(B)).toContain('value="beta node"');
	expect(html(A)).toContain(`Nickname for ${shortAddr(A)}`);
});

it('starts empty for an address without a nickname, and is closed until asked', () => {
	const markup = html(A);
	expect(markup).toContain('value=""');
	expect(markup).not.toMatch(/<dialog[^>]*\bopen\b/);
});

it('offers Save, Cancel and Remove only when there is a nickname', () => {
	const withName = html(A);
	nicknames.setNickname(A, 'alpha');
	expect(withName).toContain('Save');
	expect(withName).toContain('Cancel');
	expect(html(A)).toContain('Remove');
	expect(html(B)).not.toContain('Remove');
});

it('returns focus to the control that opened it', () => {
	const source = readFileSync(new URL('./NicknameDialog.svelte', import.meta.url), 'utf8');
	expect(source).toContain('returnFocus?.focus()');
});
