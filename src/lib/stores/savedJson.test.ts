import { afterEach, expect, it, vi } from 'vitest';

vi.mock('$app/environment', () => ({ browser: false }));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

it('never touches a localStorage that exists when browser is false', async () => {
	const getItem = vi.fn(() => JSON.stringify({ A: 'saved' }));
	const setItem = vi.fn();
	const removeItem = vi.fn();
	vi.stubGlobal('localStorage', {
		getItem,
		setItem,
		removeItem,
		clear: vi.fn(),
		key: vi.fn(),
		length: 0
	});

	vi.resetModules();
	const { nicknames } = await import('./nicknames');
	const { favorites } = await import('../../stores/favorites');

	nicknames.setNickname('A', 'alpha');
	nicknames.removeNickname('A');
	nicknames.reset();
	favorites.toggle('A');
	favorites.reset();

	expect(getItem).not.toHaveBeenCalled();
	expect(setItem).not.toHaveBeenCalled();
	expect(removeItem).not.toHaveBeenCalled();
});
