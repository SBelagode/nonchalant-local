export default defineEventHandler((event) => {
	const isProd = process.env.NODE_ENV === "production";
	if (!isProd) {
		const origin = getRequestHeader(event, "origin") || "*";
		const reqHeaders =
			getRequestHeader(event, "access-control-request-headers") || "authorization, content-type";
		setHeader(event, "Access-Control-Allow-Origin", origin);
		setHeader(event, "Vary", "Origin");
		setHeader(event, "Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
		setHeader(event, "Access-Control-Allow-Headers", reqHeaders);
	}
	return sendNoContent(event, 204);
});
