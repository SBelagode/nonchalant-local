import { createClient } from "@supabase/supabase-js";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

type CaptionExampleRow = {
	image_description: string;
	caption: string;
	explanation: string;
	priority: number;
};

type CaptionExampleResponse = {
	image_description: string;
	caption: string;
	explanation: string;
	priority: number;
};

function formatCaptionExamplesText(examples: CaptionExampleResponse[]): string {
	let captionExamplesText = "";

	for (const example of examples) {
		captionExamplesText += "Image Description: " + example.image_description + "\n";
		captionExamplesText += "Caption: " + example.caption + "\n";
		captionExamplesText += "Explanation: " + example.explanation + "\n";
		captionExamplesText += "****\n\n";
	}

	return captionExamplesText;
}

export async function getRandomCaptionExamplesText(count: number): Promise<string> {
	const randomCaptionExamples: CaptionExampleResponse[] = await getRandomCaptionExamples(count);

	return formatCaptionExamplesText(randomCaptionExamples);
}

export async function getAllCaptionExamplesText(): Promise<string> {
	const allCaptionExamples = await getAllCaptionExamples();
	return formatCaptionExamplesText(allCaptionExamples);
}

export async function getRandomCaptionExamples(count: number): Promise<CaptionExampleResponse[]> {
	if (!Number.isInteger(count) || count < 0) {
		throw new Error("count must be a non-negative integer");
	}

	if (count === 0) {
		return [];
	}

	const { data, error } = await supabaseClient
		.from("caption_examples")
		.select("image_description, caption, explanation, priority");

	if (error) {
		throw error;
	}

	if (!data || data.length === 0) {
		return [];
	}

	const rows = data as unknown as CaptionExampleRow[];
	const shuffled = fisherYatesShuffle(rows);
	const randomSelection = shuffled.slice(0, Math.min(count, shuffled.length));

	return randomSelection.sort((left, right) => right.priority - left.priority).map(mapExampleRow);
}

export async function getAllCaptionExamples(): Promise<CaptionExampleResponse[]> {
	const { data, error } = await supabaseClient
		.from("caption_examples")
		.select("image_description, caption, explanation, priority")
		.order("priority", { ascending: false });

	if (error) {
		throw error;
	}

	if (!data || data.length === 0) {
		return [];
	}

	const rows = data as unknown as CaptionExampleRow[];
	return rows.map(mapExampleRow);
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

function mapExampleRow(example: CaptionExampleRow): CaptionExampleResponse {
	return {
		image_description: example.image_description,
		caption: example.caption,
		explanation: example.explanation,
		priority: example.priority,
	};
}
