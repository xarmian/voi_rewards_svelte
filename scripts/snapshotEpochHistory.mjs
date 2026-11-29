import { mkdir, writeFile } from 'node:fs/promises';
import { config } from '../src/lib/config.ts';

const now = new Date();
const cutoff = Date.parse('2026-12-08T23:59:59Z');
const response = await fetch(`${config.proposalApiBaseUrl}?action=epoch-detail`, {
	signal: AbortSignal.timeout(30000)
});
if (!response.ok) throw new Error(`Epoch history request failed: HTTP ${response.status}`);
const payload = await response.json();
if (!Array.isArray(payload.epochs) || payload.error) throw new Error('Invalid epoch history');
const numeric = [
	'epoch_number',
	'reward',
	'online_stake',
	'ballast_stake',
	'eligible_online_stake',
	'apr',
	'participating_wallets'
];
const epochs = payload.epochs
	.flatMap((raw) => {
		const start = Date.parse(raw.epoch_start);
		const end = Date.parse(raw.epoch_end);
		if (!Number.isFinite(start) || !Number.isFinite(end) || start > end)
			throw new Error('Invalid epoch dates');
		if (end > cutoff || end >= now.getTime()) return [];
		const row = {
			epoch_number: 0,
			epoch_start: new Date(start).toISOString(),
			epoch_end: new Date(end).toISOString()
		};
		for (const key of numeric) {
			if (
				raw[key] === null ||
				raw[key] === undefined ||
				String(raw[key]).trim() === '' ||
				!Number.isFinite(Number(raw[key]))
			)
				throw new Error(`Invalid ${key}`);
			row[key] = Number(raw[key]);
		}
		return [row];
	})
	.sort((a, b) => a.epoch_number - b.epoch_number);
if (
	!epochs.length ||
	epochs.some((row, index) => row.epoch_number !== index + 1) ||
	epochs.at(-1).epoch_number > 110
)
	throw new Error('Epochs must be contiguous from 1 through at most 110');
const metadata = {
	final_epoch: epochs.at(-1).epoch_number,
	generated_at: now.toISOString(),
	source: 'epoch-detail'
};
const output = `${JSON.stringify(metadata, null, 2).slice(0, -2)},\n  "epochs": [\n${epochs.map((row) => '    ' + JSON.stringify(row)).join(',\n')}\n  ]\n}\n`;
await mkdir(new URL('../static/data/', import.meta.url), { recursive: true });
await writeFile(new URL('../static/data/epoch-history.json', import.meta.url), output);
console.log(`Saved ${epochs.length} completed epochs through ${metadata.final_epoch}.`);
