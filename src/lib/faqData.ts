import faqDataRaw from '$lib/faqData.json';

export interface FAQItem {
	question: string;
	anchor: string;
	answer: string;
	category: string;
	sort: number;
	recent?: string;
}

export const faqData: FAQItem[] = faqDataRaw
	.map(({ realtime, ...base }) => ({ ...base, ...realtime }))
	.sort((a, b) => a.sort - b.sort);
