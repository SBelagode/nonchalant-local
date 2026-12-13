// Global CORS middleware for local/dev and generic deployments.
// Adds permissive CORS headers and handles preflight requests.

import { isLocalMode } from "~/local/config";

export default defineEventHandler((event) => {
	// The local guard (00-local-guard.ts) allows only configured origins.
	if (isLocalMode()) return;
	const method = getMethod(event);
	const isProd = process.env.NODE_ENV === "production";

	const origin = getRequestHeader(event, "origin") || "*";
	const reqHeaders =
		getRequestHeader(event, "access-control-request-headers") || "authorization, content-type";
	const pnaRequested = getRequestHeader(event, "access-control-request-private-network") === "true";

	// Reflect origin for broader compatibility when credentials may be used.
	if (!isProd) {
		setHeader(event, "Access-Control-Allow-Origin", origin);
		setHeader(event, "Vary", "Origin");
		setHeader(event, "Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
		setHeader(event, "Access-Control-Allow-Headers", reqHeaders);
		setHeader(event, "Access-Control-Max-Age", 600);
		if (pnaRequested) {
			setHeader(event, "Access-Control-Allow-Private-Network", "true");
		}
	}

	// Set to true only if you use cookies; Authorization header does not require it.
	// setHeader(event, 'Access-Control-Allow-Credentials', 'true')

	if (method === "OPTIONS") {
		// Preflight response
		return sendNoContent(event, 204);
	}
});
