import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function parseFile(path) {
	const content = readFileSync(path, 'utf8');
	const [frontmatter, ...answerParts] = content.split('---').filter(Boolean);
	const metadata = {};
	for (const line of frontmatter.split('\n')) {
		const [key, ...parts] = line.split(':').map((part) => part.trim());
		if (key && parts.length) {
			const value = parts.join(':').trim();
			metadata[key] = key === 'sort' ? parseInt(value, 10) : value.replace(/^['"]|['"]$/g, '');
		}
	}
	return { ...metadata, answer: answerParts.join('---').trim() };
}

export function buildFaqItems(faqDir) {
	return readdirSync(faqDir)
		.filter((file) => file.endsWith('.md'))
		.map((file) => {
			const base = parseFile(join(faqDir, file));
			const item = {
				question: base.question,
				answer: base.answer,
				category: base.category,
				sort: base.sort,
				recent: base.recent,
				anchor: base.question.toLowerCase().replace(/[^\w]+/g, '-')
			};
			const variantPath = join(faqDir, 'realtime', file);
			if (existsSync(variantPath)) {
				const variant = parseFile(variantPath);
				item.realtime = { question: variant.question ?? base.question, answer: variant.answer };
			}
			return item;
		});
}
