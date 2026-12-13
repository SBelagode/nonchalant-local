import { describe, expect, it } from "@jest/globals";
import {
	generateClientId,
	generateClientSecret,
	hashClientSecret,
	sha256Hex,
	verifyClientSecret,
} from "./client-secret";

describe("client secrets", () => {
	it("generates identifiers with distinct public and secret prefixes", () => {
		expect(generateClientId()).toMatch(/^ncl_[A-Za-z0-9_-]{22}$/);
		expect(generateClientSecret()).toMatch(/^ncs_[A-Za-z0-9_-]{43}$/);
	});

	it("hashes and verifies a client secret", async () => {
		const secret = generateClientSecret();
		const storedHash = await hashClientSecret(secret);

		expect(storedHash).not.toContain(secret);
		expect(storedHash).toMatch(/^[a-f0-9]{64}$/);
		expect(storedHash).toBe(sha256Hex(secret));
		await expect(verifyClientSecret(secret, storedHash)).resolves.toBe(true);
		await expect(verifyClientSecret(`${secret}-wrong`, storedHash)).resolves.toBe(false);
	});

	it("uses the same digest for the same secret", async () => {
		const secret = generateClientSecret();

		await expect(hashClientSecret(secret)).resolves.toBe(await hashClientSecret(secret));
	});

	it("rejects blank secrets and malformed hashes", async () => {
		await expect(hashClientSecret("   ")).rejects.toThrow("Client secret must not be blank");
		await expect(verifyClientSecret("secret", "not-a-valid-hash")).resolves.toBe(false);
	});
});
