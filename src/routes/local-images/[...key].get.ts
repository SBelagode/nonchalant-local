// LOCAL DEVELOPMENT ONLY. images.url points here. An image is returned only to a caller who may
// read the images row with that exact URL under the database's RLS: with a user's bearer token,
// their own images plus public and shared ones; without one, only public and shared images.
// With migration 036, images of deliberately posted captions are also returned to anyone.
// The bytes are streamed from the private bucket, so no signed Storage URL reaches the browser.
// Missing, unauthorized and malformed keys all get the same 404, so the route reveals nothing.
// Temporary upload keys are never an images.url, so they are never served.
import { createClient } from "@supabase/supabase-js";
import { createError, defineEventHandler, getRequestHeader, getRouterParam, setResponseHeaders } from "h3";
import { isLocalMode } from "~/local/config";
import { isValidKey, localImageStorage } from "~/local/storage";
import { authenticateRequest } from "~/utils/authenticate-request";
import { createRequestDbContext } from "~/utils/request-db-context";

const notFound = () => createError({ statusCode: 404, statusMessage: "Not Found", message: "Not found" });

async function readerClient(event: Parameters<typeof authenticateRequest>[0]) {
	if (!getRequestHeader(event, "authorization")) {
		return createClient(process.env.SUPABASE_URL ?? "", process.env.SUPABASE_ANON_KEY ?? "", {
			auth: { persistSession: false, autoRefreshToken: false },
		});
	}
	// A token that is present must be a valid user token (401 otherwise).
	const principal = await authenticateRequest(event);
	if (principal.type !== "user") throw notFound();
	return createRequestDbContext(principal).supabase;
}

export default defineEventHandler(async (event) => {
	if (!isLocalMode()) throw notFound();
	const key = getRouterParam(event, "key", { decode: false }) ?? "";
	if (!isValidKey(key) || !key.startsWith("content/")) throw notFound();
	const storage = localImageStorage();

	const reader = await readerClient(event);
	const { data, error } = await reader
		.from("images")
		.select("id")
		.eq("url", storage.referenceUrl(key))
		.limit(1)
		.maybeSingle();
	if (error || !data) {
		// With migration 036, an image with a deliberately posted caption is also shown to
		// other users and visitors. The check runs as this caller and returns only true/false.
		const { data: allowed, error: checkError } = await reader.rpc("can_read_local_image_object", {
			p_name: key,
		});
		if (checkError || allowed !== true) throw notFound();
	}

	const { buffer, contentType } = await storage.download(key);
	setResponseHeaders(event, {
		"Content-Type": /^image\/(jpeg|png|webp|gif)$/.test(contentType) ? contentType : "application/octet-stream",
		"Content-Length": String(buffer.length),
		// Private: the answer depends on who asked.
		"Cache-Control": "private, max-age=300",
		Vary: "Authorization",
		"X-Content-Type-Options": "nosniff",
		"Content-Security-Policy": "default-src 'none'; sandbox",
		"Referrer-Policy": "no-referrer",
	});
	return buffer;
});
