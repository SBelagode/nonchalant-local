import { defineEventHandler, getRequestHeader, sendNoContent, setResponseHeaders } from "h3";
import { isLocalMode, localConfig, localReady } from "~/local/config";
import { guardLocalRequest } from "~/local/request-guard";

export default defineEventHandler((event) => {
	if (!isLocalMode()) return;
	const decision = guardLocalRequest(
		{
			method: event.method,
			path: event.path,
			host: getRequestHeader(event, "host"),
			origin: getRequestHeader(event, "origin"),
		},
		localConfig(),
		localReady(),
	);
	// The project's tsconfig is not strict, so narrow on a property rather than on ok.
	if ("status" in decision) {
		event.node.res.statusCode = decision.status;
		event.node.res.setHeader("Content-Type", "application/json");
		event.node.res.end(JSON.stringify({ statusCode: decision.status, message: decision.message }));
		return;
	}
	if (!decision.ok) return;
	if (decision.corsOrigin) {
		setResponseHeaders(event, {
			"Access-Control-Allow-Origin": decision.corsOrigin,
			Vary: "Origin",
			"Access-Control-Allow-Methods": "GET,POST,OPTIONS",
			"Access-Control-Allow-Headers": "authorization, content-type, idempotency-key",
			"Access-Control-Max-Age": "600",
		});
	}
	if (decision.preflight) return sendNoContent(event, 204);
});
