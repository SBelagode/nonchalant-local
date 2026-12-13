import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

export function generateClientId() {
	return `ncl_${randomBytes(16).toString("base64url")}`;
}

export function generateClientSecret() {
	return `ncs_${randomBytes(32).toString("base64url")}`;
}

export function sha256Hex(value: string) {
	return createHash("sha256").update(value, "utf8").digest("hex");
}

function safeEqual(value: string, expected: string) {
	const valueBuffer = Buffer.from(value, "utf8");
	const expectedBuffer = Buffer.from(expected, "utf8");

	return (
		valueBuffer.length === expectedBuffer.length && timingSafeEqual(valueBuffer, expectedBuffer)
	);
}

export async function hashClientSecret(secret: string) {
	if (secret.trim() === "") {
		throw new Error("Client secret must not be blank");
	}

	return sha256Hex(secret);
}

export async function verifyClientSecret(secret: string, storedHash: string | null) {
	if (!storedHash) {
		return false;
	}

	const normalizedHash = storedHash.trim().toLowerCase();
	if (!SHA256_HEX_PATTERN.test(normalizedHash)) {
		return false;
	}

	return safeEqual(sha256Hex(secret), normalizedHash);
}
