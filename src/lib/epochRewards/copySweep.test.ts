import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { expect, test } from 'vitest';
import allowlist from './copyAllowlist.json';
const entries = allowlist as Record<string, { tag: string; lines: string[] }>;
// The removed weekly-rewards switch, spelled so this guard is not itself a hit.
const removedSwitch = ['EPOCH', 'REWARDS', 'ENABLED'].join('_');
test('every reward-copy search hit is reviewed as real-time only or not applicable', () => {
	let hits: string[] = [];
	try {
		hits = execFileSync(
			'git',
			[
				'grep',
				'-n',
				'-i',
				'-E',
				'weekly|each week|per week|a week|Sunday|testing|while funded|epoch',
				'--',
				'src',
				'static/content'
			],
			{ encoding: 'utf8' }
		)
			.trim()
			.split('\n')
			.filter(Boolean);
	} catch (error) {
		if (!(error instanceof Error && 'status' in error && error.status === 1)) throw error;
	}
	const unlisted: string[] = [];
	for (const hit of hits) {
		const [, file, line] = hit.match(/^([^:]+):\d+:(.*)$/) ?? [];
		if (
			!file ||
			/\.test\.|\/epochRewards\/|\/relay|\/archive\/testnet\/|\/fixtures\/|faqData.json$/.test(
				file
			) ||
			/(?:Project|QuestCard|NetworkReport|WeeklyReports)\.svelte$/.test(file) ||
			file === 'src/routes/api/reports/+server.ts'
		)
			continue;
		if (!entries[file]?.lines.includes(line.trim())) unlisted.push(`${file}: ${line.trim()}`);
	}
	expect(unlisted).toEqual([]);
	for (const [file, entry] of Object.entries(entries)) {
		expect(['realtime', 'n/a']).toContain(entry.tag);
		if (entry.tag !== 'realtime') continue;
		if (file.startsWith('static/content/faq/'))
			expect(existsSync(file.replace('/faq/', '/faq/realtime/'))).toBe(true);
		else expect(readFileSync(file, 'utf8'), file).not.toContain(removedSwitch);
	}
});
