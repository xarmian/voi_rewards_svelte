import { Buffer } from 'buffer';

// Browser modules (src/lib/chain and others) call the Node global Buffer, which no browser provides.
globalThis.Buffer ??= Buffer;
