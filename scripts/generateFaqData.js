import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildFaqItems } from './faqData.mjs';

const faqItems = buildFaqItems(join(process.cwd(), 'static', 'content', 'faq'));
writeFileSync(join(process.cwd(), 'src', 'lib', 'faqData.json'), JSON.stringify(faqItems, null, 2));
console.log('FAQ data generated successfully');
