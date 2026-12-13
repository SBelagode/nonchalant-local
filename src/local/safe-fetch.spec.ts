import { EventEmitter } from "node:events";
import { describe, expect, it } from "@jest/globals";
import { fetchExternalImage, isPublicAddress, validateExternalImageUrl } from "./safe-fetch";

const allowedHosts = new Set(["images.example.com"]);
const url = "https://images.example.com/cat.png";

type Reply = { status?: number; headers?: Record<string, string>; chunks?: Buffer[] };
// A fake https.request that runs the pinned DNS lookup, then answers like a server would.
function fakeRequest(addresses: { address: string; family: number }[], reply: Reply = {}) {
	const seen: { connectedTo?: string } = {};
	const requestImpl = ((_url: URL, options: { lookup: Function }, onResponse: Function) => {
		const req = new EventEmitter() as EventEmitter & { end(): void; destroy(error?: Error): void };
		req.destroy = (error?: Error) => { if (error) req.emit("error", error); };
		req.end = () => {
			options.lookup("images.example.com", {}, (error: Error | null, address: string) => {
				if (error) return req.emit("error", error);
				seen.connectedTo = address;
				const response = new EventEmitter() as EventEmitter & Record<string, unknown>;
				response.statusCode = reply.status ?? 200;
				response.headers = reply.headers ?? { "content-type": "image/png" };
				response.resume = () => undefined;
				onResponse(response);
				for (const chunk of reply.chunks ?? [Buffer.from("png-bytes")]) response.emit("data", chunk);
				response.emit("end");
			});
		};
		return req;
	}) as never;
	const lookup = ((_host: string, _options: unknown, callback: Function) =>
		callback(null, addresses)) as never;
	return { requestImpl, lookup, seen };
}

describe("external image fetch", () => {
	it("downloads from an allowlisted host and connects to the checked address", async () => {
		const fake = fakeRequest([{ address: "93.184.216.34", family: 4 }]);
		const result = await fetchExternalImage(url, { allowedHosts, ...fake });
		expect(result).toEqual({ contentType: "image/png", buffer: Buffer.from("png-bytes") });
		expect(fake.seen.connectedTo).toBe("93.184.216.34");
	});

	it("refuses hosts, schemes and ports outside the rules before any network access", () => {
		for (const value of [
			"http://images.example.com/cat.png",
			"https://images.example.com:8443/cat.png",
			"https://user:pass@images.example.com/cat.png",
			"https://93.184.216.34/cat.png",
			"https://[::1]/cat.png",
			"https://other.example.com/cat.png",
			"https://images.almostcrackd.ai/cat.png",
			"file:///etc/passwd",
			"not a url",
		]) {
			expect(() => validateExternalImageUrl(value, allowedHosts)).toThrow();
		}
	});

	it("refuses a host that resolves to any private address, including mixed answers", async () => {
		for (const addresses of [
			[{ address: "127.0.0.1", family: 4 }],
			[{ address: "169.254.169.254", family: 4 }],
			[{ address: "10.1.2.3", family: 4 }],
			[{ address: "93.184.216.34", family: 4 }, { address: "192.168.0.10", family: 4 }],
			[{ address: "::ffff:127.0.0.1", family: 6 }],
			[{ address: "fd00::1", family: 6 }],
		]) {
			const fake = fakeRequest(addresses);
			await expect(fetchExternalImage(url, { allowedHosts, ...fake })).rejects.toMatchObject({
				statusCode: 403,
			});
			expect(fake.seen.connectedTo).toBeUndefined();
		}
	});

	it("does not follow redirects", async () => {
		const fake = fakeRequest([{ address: "93.184.216.34", family: 4 }], {
			status: 302,
			headers: { location: "http://169.254.169.254/latest/meta-data" },
		});
		await expect(fetchExternalImage(url, { allowedHosts, ...fake })).rejects.toThrow(/redirects/);
	});

	it("refuses non-images, failed responses and oversized bodies", async () => {
		const ip = [{ address: "93.184.216.34", family: 4 }];
		await expect(fetchExternalImage(url, { allowedHosts,
			...fakeRequest(ip, { headers: { "content-type": "text/html" } }) })).rejects.toThrow(/did not return an image/);
		await expect(fetchExternalImage(url, { allowedHosts, ...fakeRequest(ip, { status: 404 }) }))
			.rejects.toMatchObject({ statusCode: 502 });
		await expect(fetchExternalImage(url, { allowedHosts,
			...fakeRequest(ip, { headers: { "content-type": "image/png", "content-length": String(30e6) } }) }))
			.rejects.toMatchObject({ statusCode: 413 });
		await expect(fetchExternalImage(url, { allowedHosts,
			...fakeRequest(ip, { chunks: [Buffer.alloc(15e6), Buffer.alloc(15e6)] }) }))
			.rejects.toMatchObject({ statusCode: 413 });
	});

	it("classifies public and private addresses", () => {
		for (const address of ["93.184.216.34", "8.8.8.8", "2606:4700::1111"]) {
			expect(isPublicAddress(address)).toBe(true);
		}
		for (const address of ["0.0.0.0", "100.64.0.1", "172.16.5.5", "224.0.0.1", "::1", "fe80::1",
			"64:ff9b::7f00:1", "not-an-ip"]) {
			expect(isPublicAddress(address)).toBe(false);
		}
	});
});
