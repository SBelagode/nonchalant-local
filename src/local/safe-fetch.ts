// LOCAL DEVELOPMENT ONLY. Downloads an image from an explicitly allowlisted public host.
// Protects against server-side request forgery: HTTPS on port 443 only, exact host allowlist,
// every resolved address must be public, the connection is pinned to the checked address (so
// DNS rebinding cannot swap it), redirects are refused, and size and time are bounded.
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { createError } from "h3";
import { MAX_IMAGE_BYTES } from "./storage";
import { isCourseDomain } from "./config";

const blocked = new BlockList();
for (const [network, prefix] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 4],
	["240.0.0.0", 4],
] as const) {
	blocked.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
	["::", 128],
	["::1", 128],
	["64:ff9b::", 96],
	["100::", 64],
	["2001::", 23],
	["2001:db8::", 32],
	["fc00::", 7],
	["fe80::", 10],
	["ff00::", 8],
] as const) {
	blocked.addSubnet(network, prefix, "ipv6");
}

export function isPublicAddress(address: string) {
	const family = isIP(address);
	if (family === 0) return false;
	if (family === 6) {
		// IPv4-mapped IPv6 (::ffff:a.b.c.d) is refused outright. It is not added to the
		// BlockList because Node applies that rule to every plain IPv4 address too.
		const normalized = new URL(`http://[${address}]`).hostname.toLowerCase();
		if (normalized.startsWith("[::ffff:")) return false;
	}
	return !blocked.check(address, family === 4 ? "ipv4" : "ipv6");
}

const rejected = (message: string, statusCode = 400) => createError({ statusCode, message });

export type SafeFetchOptions = {
	allowedHosts: Set<string>;
	lookup?: typeof dnsLookup;
	requestImpl?: typeof request;
	timeoutMs?: number;
};

export function validateExternalImageUrl(value: string, allowedHosts: Set<string>) {
	if (typeof value !== "string" || !URL.canParse(value)) throw rejected("imageUrl must be a URL");
	const url = new URL(value);
	if (url.protocol !== "https:") throw rejected("Only https image URLs are allowed");
	if (url.port && url.port !== "443") throw rejected("Only the default https port is allowed");
	if (url.username || url.password) throw rejected("Image URLs cannot include credentials");
	const host = url.hostname.toLowerCase();
	if (isIP(host.replace(/^\[|\]$/g, ""))) throw rejected("Image URLs must use a host name");
	if (isCourseDomain(host) || !allowedHosts.has(host)) {
		throw rejected("This image host is not approved for local development", 403);
	}
	return url;
}

export function fetchExternalImage(
	value: string,
	{ allowedHosts, lookup = dnsLookup, requestImpl = request, timeoutMs = 10_000 }: SafeFetchOptions,
): Promise<{ contentType: string; buffer: Buffer }> {
	const url = validateExternalImageUrl(value, allowedHosts);
	return new Promise((resolve, reject) => {
		// Resolve every address and refuse the request if any is private; then connect only to
		// the address that was checked.
		const pinnedLookup = (
			hostname: string,
			_options: unknown,
			callback: (error: Error | null, address: string, family: number) => void,
		) => {
			lookup(hostname, { all: true }, (error, addresses) => {
				const list = addresses as unknown as LookupAddress[];
				if (error || !list?.length) return callback(error ?? new Error("DNS failed"), "", 0);
				if (!list.every((entry) => isPublicAddress(entry.address))) {
					return callback(
						Object.assign(new Error("Image host resolves to a private address"), {
							statusCode: 403,
						}),
						"",
						0,
					);
				}
				callback(null, list[0].address, list[0].family);
			});
		};
		const req = requestImpl(
			url,
			{
				method: "GET",
				lookup: pinnedLookup as never,
				headers: { Accept: "image/*", "User-Agent": "nonchalant-local/1.0" },
				timeout: timeoutMs,
			},
			(response) => {
				const status = response.statusCode ?? 0;
				if (status >= 300 && status < 400) {
					response.resume();
					return reject(rejected("Image URL redirects are not followed", 400));
				}
				if (status !== 200) {
					response.resume();
					return reject(rejected("Image download failed", 502));
				}
				const contentType = String(response.headers["content-type"] ?? "");
				if (!contentType.toLowerCase().startsWith("image/")) {
					response.resume();
					return reject(rejected("The URL did not return an image"));
				}
				const declared = Number(response.headers["content-length"] ?? 0);
				if (declared > MAX_IMAGE_BYTES) {
					response.resume();
					return reject(rejected("Image is too large", 413));
				}
				const chunks: Buffer[] = [];
				let size = 0;
				response.on("data", (chunk: Buffer) => {
					size += chunk.length;
					if (size > MAX_IMAGE_BYTES) {
						req.destroy();
						reject(rejected("Image is too large", 413));
						return;
					}
					chunks.push(chunk);
				});
				response.on("end", () => resolve({ contentType, buffer: Buffer.concat(chunks) }));
				response.on("error", reject);
			},
		);
		req.on("timeout", () => req.destroy(Object.assign(new Error("Image download timed out"), {
			statusCode: 504,
		})));
		req.on("error", (error: Error & { statusCode?: number }) =>
			reject(rejected(error.statusCode === 403 ? error.message : "Image download failed",
				error.statusCode ?? 502)),
		);
		req.end();
	});
}
