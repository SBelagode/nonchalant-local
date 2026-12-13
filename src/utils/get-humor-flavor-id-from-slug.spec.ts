import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockCreateError = jest.fn(
	(input: { statusCode?: number; statusMessage?: string; message?: string; data?: unknown }) =>
		Object.assign(new Error(input.message ?? input.statusMessage ?? "Error"), input),
);

jest.mock("h3", () => ({
	createError: (...args: Parameters<typeof mockCreateError>) => mockCreateError(...args),
}));

function makeContext(result: { data: { id: number } | null; error: unknown }) {
	const maybeSingle = jest.fn(async () => result);
	const eq = jest.fn(() => ({ maybeSingle }));
	const select = jest.fn(() => ({ eq }));
	const from = jest.fn(() => ({ select }));

	return {
		context: {
			type: "machine",
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["captions:write"],
			supabase: { from },
		},
		from,
		select,
		eq,
		maybeSingle,
	};
}

describe("getHumorFlavorIdFromSlugForContext", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("looks up a humor flavor ID by slug through the request context", async () => {
		const { getHumorFlavorIdFromSlugForContext } = await import("./get-humor-flavor-id-from-slug");
		const { context, from, select, eq } = makeContext({
			data: { id: 7 },
			error: null,
		});

		await expect(
			getHumorFlavorIdFromSlugForContext(context as never, "dry-campus-roasts"),
		).resolves.toBe(7);

		expect(from).toHaveBeenCalledWith("humor_flavors");
		expect(select).toHaveBeenCalledWith("id");
		expect(eq).toHaveBeenCalledWith("slug", "dry-campus-roasts");
	});

	it("throws a 404 when no flavor matches the slug", async () => {
		const { getHumorFlavorIdFromSlugForContext } = await import("./get-humor-flavor-id-from-slug");
		const { context } = makeContext({
			data: null,
			error: null,
		});

		await expect(
			getHumorFlavorIdFromSlugForContext(context as never, "missing-flavor"),
		).rejects.toMatchObject({
			statusCode: 404,
			message: "Humor flavor not found with slug missing-flavor",
		});
	});
});
