import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type Event = { params: Record<string, string>; headers: Record<string, string>; auth?: string };
const sha = "a".repeat(64);
const ref = (key: string) => `http://127.0.0.1:4020/local-images/${key}`;
let mockLocal = true;
// Rows each kind of reader may see under RLS: images.url values.
let mockVisible: { anon: string[]; user: string[] };
const mockDownload = jest.fn(async () => ({ buffer: Buffer.from("jpeg-bytes"), contentType: "image/jpeg" }));
const mockAuthenticate = jest.fn(async () => ({ type: "user", userId: "u1", token: "t" }) as unknown);
const reads: { reader: string; url: unknown }[] = [];
// Object names whose image has a deliberately posted caption (migration 036's check).
let mockPosted: string[] = [];
const client = (reader: "anon" | "user") => ({
	rpc: async (name: string, args: { p_name: string }) => {
		reads.push({ reader, url: `${name}:${args.p_name}` });
		return { data: mockPosted.includes(args.p_name), error: null };
	},
	from: () => {
		let url: unknown;
		const builder = {
			select: () => builder,
			eq: (_column: string, value: unknown) => { url = value; return builder; },
			limit: () => builder,
			maybeSingle: async () => {
				reads.push({ reader, url });
				return { data: mockVisible[reader].includes(url as string) ? { id: "img" } : null, error: null };
			},
		};
		return builder;
	},
});

jest.mock("h3", () => ({
	defineEventHandler: (handler: unknown) => handler,
	createError: (input: { statusCode: number; message: string }) => Object.assign(new Error(input.message), input),
	getRouterParam: (event: Event, name: string) => event.params[name],
	getRequestHeader: (event: Event, name: string) => (name === "authorization" ? event.auth : undefined),
	setResponseHeaders: (event: Event, headers: Record<string, string>) => Object.assign(event.headers, headers),
}));
jest.mock("@supabase/supabase-js", () => ({ createClient: () => client("anon") }));
jest.mock("~/local/config", () => ({ isLocalMode: () => mockLocal }));
jest.mock("~/local/storage", () => ({
	isValidKey: (key: string) => /^(content\/[0-9a-f]{64}|uploads\/[0-9a-f-]{36}\/[0-9a-f-]{36})$/.test(key),
	localImageStorage: () => ({ referenceUrl: ref, download: (...args: unknown[]) => mockDownload(...args) }),
}));
jest.mock("~/utils/authenticate-request", () => ({ authenticateRequest: (...args: unknown[]) => mockAuthenticate(...args) }));
jest.mock("~/utils/request-db-context", () => ({ createRequestDbContext: () => ({ supabase: client("user") }) }));

async function get(key: string, auth?: string) {
	const { default: handler } = await import("./local-images/[...key].get");
	const event: Event = { params: { key }, headers: {}, auth };
	const body = await (handler as (event: Event) => Promise<unknown>)(event);
	return { body, headers: event.headers };
}

describe("local image route", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		reads.length = 0;
		mockLocal = true;
		mockVisible = { anon: [], user: [ref(`content/${sha}`)] };
		mockPosted = [];
	});

	it("serves the image bytes to a user who may read its row", async () => {
		const { body, headers } = await get(`content/${sha}`, "Bearer t");
		expect(Buffer.from(body as Buffer).toString()).toBe("jpeg-bytes");
		expect(headers["Content-Type"]).toBe("image/jpeg");
		expect(headers["Cache-Control"]).toBe("private, max-age=300");
		expect(headers.Vary).toBe("Authorization");
		expect(reads).toEqual([{ reader: "user", url: ref(`content/${sha}`) }]);
		expect(JSON.stringify(headers)).not.toMatch(/token|sign/i);
	});

	it("refuses a private image to a caller without a token, without reading storage", async () => {
		await expect(get(`content/${sha}`)).rejects.toMatchObject({ statusCode: 404 });
		expect(reads[0].reader).toBe("anon");
		expect(mockDownload).not.toHaveBeenCalled();
	});

	it("serves public and shared images without a token", async () => {
		mockVisible.anon = [ref(`content/${sha}`)];
		await expect(get(`content/${sha}`)).resolves.toBeTruthy();
	});

	it("refuses another user's private image", async () => {
		mockVisible.user = [];
		await expect(get(`content/${sha}`, "Bearer t")).rejects.toMatchObject({ statusCode: 404 });
		expect(mockDownload).not.toHaveBeenCalled();
	});

	it("serves an image with a deliberately posted caption to visitors and other users (036)", async () => {
		mockPosted = [`content/${sha}`];
		mockVisible.user = [];
		await expect(get(`content/${sha}`)).resolves.toBeTruthy();
		await expect(get(`content/${sha}`, "Bearer t")).resolves.toBeTruthy();
		expect(reads.filter((read) => String(read.url).startsWith("can_read_local_image_object:"))).toHaveLength(2);
	});

	it("still refuses an unposted private image after the 036 check", async () => {
		mockPosted = [`content/${"b".repeat(64)}`];
		await expect(get(`content/${sha}`)).rejects.toMatchObject({ statusCode: 404 });
		expect(mockDownload).not.toHaveBeenCalled();
	});

	it("never serves temporary upload targets or malformed keys", async () => {
		for (const key of [`uploads/${"1".repeat(8)}-1111-4111-8111-111111111111/${"2".repeat(8)}-2222-4222-8222-222222222222`,
			"content/zz", `content/${sha}/x`, "../etc/passwd", ""]) {
			await expect(get(key, "Bearer t")).rejects.toMatchObject({ statusCode: 404 });
		}
		expect(reads).toEqual([]);
	});

	it("rejects an invalid token rather than falling back to anonymous access", async () => {
		mockAuthenticate.mockRejectedValueOnce(Object.assign(new Error("Invalid authorization token"), { statusCode: 401 }));
		mockVisible.anon = [ref(`content/${sha}`)];
		await expect(get(`content/${sha}`, "Bearer forged")).rejects.toMatchObject({ statusCode: 401 });
	});

	it("does not exist outside local mode", async () => {
		mockLocal = false;
		await expect(get(`content/${sha}`, "Bearer t")).rejects.toMatchObject({ statusCode: 404 });
	});
});
