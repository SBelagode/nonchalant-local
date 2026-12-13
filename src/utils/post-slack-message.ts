import { WebClient } from "@slack/web-api";

export async function postSlackMessage(channel: string, message: string) {
	const token = process.env.SLACK_BOT_TOKEN;

	if (!token) {
		throw new Error("SLACK_BOT_TOKEN is required to post Slack messages");
	}

	const client = new WebClient(token);

	const response = await client.chat.postMessage({
		channel,
		text: message,
	});

	return response;
}
