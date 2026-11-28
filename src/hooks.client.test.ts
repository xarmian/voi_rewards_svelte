import { afterEach, describe, expect, it, vi } from 'vitest';

type BufferGlobal = { Buffer?: unknown };
const g = globalThis as BufferGlobal;
const saved = Object.getOwnPropertyDescriptor(globalThis, 'Buffer');

function restoreBuffer() {
	delete g.Buffer;
	if (saved) Object.defineProperty(globalThis, 'Buffer', saved);
}

// Imports the hooks module with `globalThis.Buffer` set to `initial` (absent when undefined) and
// returns the global as the module left it. Vitest's forks worker decodes its own RPC messages
// with the global Buffer, so the global is only changed inside the mock factory, after the RPC
// round trips that load the module and just before its body runs, and is restored before any
// further RPC.
async function importHooksWith(initial: unknown): Promise<unknown> {
	vi.resetModules();
	const actual = await vi.importActual<typeof import('buffer')>('buffer');
	vi.doMock('buffer', () => {
		if (initial === undefined) delete g.Buffer;
		else g.Buffer = initial;
		return actual;
	});
	try {
		await import('./hooks.client');
		return g.Buffer;
	} finally {
		restoreBuffer();
		vi.doUnmock('buffer');
	}
}

describe('hooks.client Buffer global', () => {
	afterEach(restoreBuffer);

	it('installs a working Buffer when the runtime has none', async () => {
		const installed = await importHooksWith(undefined);
		expect(typeof installed).toBe('function');
		const B = installed as typeof import('buffer').Buffer;
		expect(B.from(new Uint8Array([1, 2])).toString('base64')).toBe('AQI=');
	});

	it('keeps an existing Buffer global', async () => {
		// A subclass, not a bare function: until the helper restores the global, the worker may
		// still decode an RPC message with it, so it has to keep Buffer's statics.
		class SentinelBuffer extends Buffer {}
		expect(await importHooksWith(SentinelBuffer)).toBe(SentinelBuffer);
	});
});
