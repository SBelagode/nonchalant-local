import { createClient } from "@supabase/supabase-js";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

type SidechatPostRow = {
	content: string | null;
	created_datetime_utc: string;
	id: string;
	like_count: number;
	post_datetime_utc: string;
};

type SidechatPostResponse = {
	content: string | null;
	created_datetime_utc: string;
	id: string;
	like_count: number;
	post_datetime_utc: string;
};

function formatSidechatPostsText(posts: SidechatPostResponse[]): string {
	if (posts.length === 0) {
		return "No sidechat posts found.";
	}

	let sidechatPostsText = "";

	for (const post of posts) {
		sidechatPostsText += "Created Datetime UTC: " + post.created_datetime_utc + "\n";
		sidechatPostsText += "Post Datetime UTC: " + post.post_datetime_utc + "\n";
		sidechatPostsText += "Like Count: " + post.like_count + "\n";
		sidechatPostsText += "Content: " + post.content + "\n";
		sidechatPostsText += "****\n\n";
	}

	return sidechatPostsText;
}

export async function getSidechatPostsFromLastHoursText(hours: number): Promise<string> {
	const sidechatPosts = await getSidechatPostsFromLastHours(hours);
	return formatSidechatPostsText(sidechatPosts);
}

export async function getSidechatPostsFromLastDaysText(days: number): Promise<string> {
	const sidechatPosts = await getSidechatPostsFromLastDays(days);
	return formatSidechatPostsText(sidechatPosts);
}

export async function getSidechatPostsFromLastHours(
	hours: number,
): Promise<SidechatPostResponse[]> {
	if (!Number.isInteger(hours) || hours <= 0) {
		throw new Error("hours must be a positive integer");
	}

	const startDatetimeUtc = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
	return getSidechatPostsSince(startDatetimeUtc);
}

export async function getSidechatPostsFromLastDays(days: number): Promise<SidechatPostResponse[]> {
	if (!Number.isInteger(days) || days <= 0) {
		throw new Error("days must be a positive integer");
	}

	const startDatetimeUtc = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
	return getSidechatPostsSince(startDatetimeUtc);
}

async function getSidechatPostsSince(startDatetimeUtc: string): Promise<SidechatPostResponse[]> {
	const { data, error } = await supabaseClient
		.from("sidechat_posts")
		.select("content, created_datetime_utc, id, like_count, post_datetime_utc")
		.gte("created_datetime_utc", startDatetimeUtc)
		.order("created_datetime_utc", { ascending: false });

	if (error) {
		throw error;
	}

	if (!data || data.length === 0) {
		return [];
	}

	const rows = data as SidechatPostRow[];
	return rows.map(mapSidechatPostRow);
}

function mapSidechatPostRow(post: SidechatPostRow): SidechatPostResponse {
	return {
		content: post.content,
		created_datetime_utc: post.created_datetime_utc,
		id: post.id,
		like_count: post.like_count,
		post_datetime_utc: post.post_datetime_utc,
	};
}
