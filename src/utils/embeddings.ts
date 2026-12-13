import { createOpenAI } from "@ai-sdk/openai";
import { embed, generateText } from "ai";

const EMBEDDING_MODEL = "text-embedding-3-small";
const KEYWORD_MODEL = "gpt-4o-mini";
const STOPWORDS = new Set([
	"a",
	"an",
	"and",
	"are",
	"at",
	"be",
	"but",
	"by",
	"for",
	"from",
	"how",
	"i",
	"in",
	"is",
	"it",
	"of",
	"on",
	"or",
	"so",
	"that",
	"the",
	"their",
	"they",
	"this",
	"to",
	"we",
	"what",
	"when",
	"where",
	"who",
	"why",
	"with",
	"you",
	"your",
	"my",
	"me",
	"our",
	"us",
	"as",
	"was",
	"were",
	"he",
	"she",
	"them",
	"those",
	"these",
	"if",
	"there",
	"then",
	"out",
	"about",
	"up",
	"down",
	"just",
	"only",
	"always",
]);
const TONE_WORDS = new Set([
	"funny",
	"silly",
	"serious",
	"sarcastic",
	"snarky",
	"sassy",
	"tone",
	"vibe",
	"vibes",
	"mood",
	"style",
	"roast",
	"gentle",
	"harsh",
]);

const openAi = createOpenAI({
	apiKey: process.env.OPENAI_API_KEY,
});

function heuristicKeywords(prompt: string, limit = 6): string {
	const promptText = prompt;
	const quotedPhrases = promptText.match(/'([^']+)'/g) ?? [];
	const tokens = promptText.replace(/'[^']+'/g, " ").match(/[A-Za-z0-9]+/g) ?? [];

	const keywords: string[] = [];
	const seen = new Set<string>();

	function addKeyword(term: string) {
		const normalized = term.toLowerCase();
		if (
			!normalized ||
			normalized.length <= 3 ||
			STOPWORDS.has(normalized) ||
			TONE_WORDS.has(normalized) ||
			seen.has(normalized)
		) {
			return;
		}

		keywords.push(term.trim());
		seen.add(normalized);
	}

	for (const phrase of quotedPhrases) {
		addKeyword(phrase.replace(/'/g, ""));
	}

	for (const token of tokens) {
		addKeyword(token);
	}

	const concise = keywords.slice(0, limit);
	return concise.length > 0 ? concise.join(", ") : promptText.trim();
}

function parseKeywordList(keywordText: string): string[] {
	if (!keywordText) {
		return [];
	}

	const parts = keywordText.split(/,|\n/).map((part) => part.trim());
	const keywords: string[] = [];
	const seen = new Set<string>();

	for (const part of parts) {
		if (!part) {
			continue;
		}

		const normalized = part.toLowerCase();
		if (seen.has(normalized) || TONE_WORDS.has(normalized)) {
			continue;
		}

		keywords.push(part);
		seen.add(normalized);
	}

	return keywords;
}

function rankKeywordsByPrevalence(keywords: string[], prompt: string) {
	const promptLower = prompt.toLowerCase();
	return keywords
		.map((keyword, index) => {
			const normalized = keyword.toLowerCase();
			const count = Math.max(promptLower.split(normalized).length - 1, 1);
			return { keyword, count, index };
		})
		.sort((a, b) => {
			if (b.count !== a.count) {
				return b.count - a.count;
			}
			return a.index - b.index;
		})
		.map(({ keyword, count }) => ({ keyword, count }));
}

function buildWeightedQuery(keywordCounts: { keyword: string; count: number }[]) {
	if (!keywordCounts.length) {
		return "";
	}

	const weightedTokens: string[] = [];

	for (const { keyword, count } of keywordCounts) {
		const repeats = Math.max(1, Math.min(count, 3));
		for (let i = 0; i < repeats; i += 1) {
			weightedTokens.push(keyword);
		}
	}

	return weightedTokens.join(", ");
}

async function generateKeywordQuery(prompt: string) {
	if (!prompt) {
		return "";
	}

	const instruction = [
		"Given an image description, output 3-6 concise comma-separated keywords or short phrases",
		"that capture the main subjects or elements only.",
		"Do not mention tone, mood, or vibe.",
		"Order the keywords from most to least prominent based on the description content.",
		"Reply with keywords only.",
	].join(" ");

	try {
		const { text } = await generateText({
			model: openAi(KEYWORD_MODEL),
			system: instruction,
			prompt: `Prompt:\n${prompt}\nKeywords:`,
			temperature: 0,
		});

		const keywordText = text?.trim();
		if (keywordText) {
			return keywordText;
		}
	} catch (error) {
		console.warn("Keyword generation fallback triggered:", error);
	}

	return heuristicKeywords(prompt);
}

export async function embedText(text: string) {
	if (!process.env.OPENAI_API_KEY) {
		throw new Error("OPENAI_API_KEY is not set");
	}

	const keywordText = await generateKeywordQuery(text);
	const keywordList = parseKeywordList(keywordText);
	const rankedKeywords = rankKeywordsByPrevalence(keywordList, text);
	const weightedQuery = buildWeightedQuery(rankedKeywords);
	const embeddingInput = weightedQuery || text;

	const { embedding } = await embed({
		model: openAi.embedding(EMBEDDING_MODEL),
		value: embeddingInput,
	});

	return embedding;
}
