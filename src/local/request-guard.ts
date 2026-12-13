// LOCAL DEVELOPMENT ONLY. Decides whether a request may reach the local API at all.
// - Host must be this loopback address and port (blocks DNS-rebinding pages).
// - Only the routes Funnybone uses are reachable; everything else is 404.
// - Browser requests must come from an allowed origin. Server-to-server calls send no Origin
//   and still need a valid user JWT on every pipeline route.
export type GuardDecision =
	| { ok: true; corsOrigin: string | null; preflight: boolean }
	| { ok: false; status: number; message: string };

const routes: [string, RegExp][] = [
	["POST", /^\/pipeline\/generate-presigned-url$/],
	["POST", /^\/pipeline\/upload-image-from-url$/],
	["POST", /^\/pipeline\/generate-captions$/],
	["GET", /^\/pipeline\/caption-job\/[0-9a-f-]{36}$/i],
	["GET", /^\/pipeline\/image-generation-state\/[0-9a-f-]{36}$/i],
	["GET", /^\/local-images\/[a-z0-9/-]+$/],
];

export function guardLocalRequest(
	request: { method: string; path: string; host?: string; origin?: string },
	config: { publicApiUrl: URL; allowedOrigins: Set<string> },
	ready: boolean,
): GuardDecision {
	const port = config.publicApiUrl.port || "80";
	const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
	if (!request.host || !hosts.has(request.host.toLowerCase())) {
		return { ok: false, status: 421, message: "Unexpected Host header" };
	}
	const path = request.path.split("?")[0];
	const preflight = request.method === "OPTIONS";
	const method = preflight ? null : request.method;
	if (!routes.some(([allowed, pattern]) => (method === null || method === allowed) && pattern.test(path))) {
		return { ok: false, status: 404, message: "Not found" };
	}
	let corsOrigin: string | null = null;
	if (request.origin !== undefined) {
		if (!config.allowedOrigins.has(request.origin)) {
			return { ok: false, status: 403, message: "Origin not allowed" };
		}
		corsOrigin = request.origin;
	}
	if (!ready && !preflight) {
		return { ok: false, status: 503, message: "The local API is still starting" };
	}
	return { ok: true, corsOrigin, preflight };
}
