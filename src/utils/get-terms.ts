import { createClient } from "@supabase/supabase-js";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

type TermRow = {
	term: string;
	definition: string;
	example: string | null;
	priority: number;
	term_types: { name: string } | { name: string }[] | null;
};

type TermResponse = {
	term: string;
	definition: string;
	example: string | null;
	priority: number;
	term_type_name: string | null;
};

function formatTermsText(terms: TermResponse[]): string {
	let termsText = "";

	for (const term of terms) {
		termsText += "Term: " + term.term;
		termsText += "\n";
		termsText += "Term Type: " + term.term_type_name;
		termsText += "\n";
		termsText += "Definition: " + term.definition;
		termsText += "\n";
		termsText += "Example: " + term.example;
		termsText += "\n";
		termsText += "****";
		termsText += "\n\n";
	}

	return termsText;
}

export async function getRandomTermsText(count: number): Promise<string> {
	const randomTerms: TermResponse[] = await getRandomTerms(count);

	return formatTermsText(randomTerms);
}

export async function getAllTermsText(): Promise<string> {
	const allTerms = await getAllTerms();
	return formatTermsText(allTerms);
}

export async function getRandomTerms(count: number): Promise<TermResponse[]> {
	if (!Number.isInteger(count) || count < 0) {
		throw new Error("count must be a non-negative integer");
	}

	if (count === 0) {
		return [];
	}

	const { data, error } = await supabaseClient
		.from("terms")
		.select("term, definition, example, priority, term_types(name)");

	if (error) {
		throw error;
	}

	if (!data || data.length === 0) {
		return [];
	}

	const rows = data as TermRow[];

	const shuffled = fisherYatesShuffle(rows);
	const randomSelection = shuffled.slice(0, Math.min(count, shuffled.length));

	return randomSelection.sort((left, right) => right.priority - left.priority).map(mapTermRow);
}

export async function getAllTerms(): Promise<TermResponse[]> {
	const { data, error } = await supabaseClient
		.from("terms")
		.select("term, definition, example, priority, term_types(name)")
		.order("priority", { ascending: false });

	if (error) {
		throw error;
	}

	if (!data || data.length === 0) {
		return [];
	}

	const rows = data as TermRow[];
	return rows.map(mapTermRow);
}

function fisherYatesShuffle<T>(input: T[]): T[] {
	const result = [...input];

	for (let index = result.length - 1; index > 0; index -= 1) {
		const swapIndex = Math.floor(Math.random() * (index + 1));
		const temp = result[index];
		result[index] = result[swapIndex];
		result[swapIndex] = temp;
	}

	return result;
}

function mapTermRow(term: TermRow): TermResponse {
	const termTypes = term.term_types;
	const termType = Array.isArray(termTypes)
		? (termTypes[0]?.name ?? null)
		: (termTypes?.name ?? null);

	return {
		term: term.term,
		definition: term.definition,
		example: term.example,
		priority: term.priority,
		term_type_name: termType,
	};
}
