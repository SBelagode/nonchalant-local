import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockCreateError = jest.fn(
	(input: { statusCode?: number; statusMessage?: string; message?: string; data?: unknown }) =>
		Object.assign(new Error(input.message ?? input.statusMessage ?? "Error"), input),
);

jest.mock("h3", () => ({
	createError: (...args: Parameters<typeof mockCreateError>) => mockCreateError(...args),
}));

function makeContext(stepRowsByFlavorId: Record<number, unknown[]>) {
	const limitFlavors = jest.fn(async (_limit: number) => ({
		data: [{ id: 9 }, { id: 8 }, { id: 7 }],
		error: null,
	}));
	const orderById = jest.fn((_column: string, _options: { ascending: boolean }) => ({
		limit: limitFlavors,
	}));
	const orderByCreated = jest.fn((_column: string, _options: { ascending: boolean }) => ({
		order: orderById,
	}));
	const selectFlavors = jest.fn((_columns: string) => ({ order: orderByCreated }));

	const stepLimit = jest.fn(async function stepLimit(this: { flavorId: number }, _limit: number) {
		return {
			data: stepRowsByFlavorId[this.flavorId] ?? [],
			error: null,
		};
	});
	const eq = jest.fn((_column: string, flavorId: number) => ({
		flavorId,
		limit: stepLimit,
	}));
	const selectSteps = jest.fn(() => ({ eq }));

	const from = jest.fn((tableName: string) => {
		if (tableName === "humor_flavors") {
			return { select: selectFlavors };
		}
		if (tableName === "humor_flavor_steps") {
			return { select: selectSteps };
		}
		throw new Error(`Unexpected table ${tableName}`);
	});

	return {
		context: { supabase: { from } },
		limitFlavors,
		orderByCreated,
		orderById,
		eq,
	};
}

describe("getLatestUsableHumorFlavorForContext", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("returns the newest flavor that has at least one step", async () => {
		const { getLatestUsableHumorFlavorForContext } = await import(
			"./get-latest-usable-humor-flavor"
		);
		const { context, orderByCreated, orderById, eq } = makeContext({
			9: [],
			8: [{ id: 80 }],
		});

		await expect(getLatestUsableHumorFlavorForContext(context as never)).resolves.toBe(8);

		expect(orderByCreated).toHaveBeenCalledWith("created_datetime_utc", { ascending: false });
		expect(orderById).toHaveBeenCalledWith("id", { ascending: false });
		expect(eq).toHaveBeenCalledWith("humor_flavor_id", 9);
		expect(eq).toHaveBeenCalledWith("humor_flavor_id", 8);
	});

	it("throws a 404 when no flavor has steps", async () => {
		const { getLatestUsableHumorFlavorForContext } = await import(
			"./get-latest-usable-humor-flavor"
		);
		const { context } = makeContext({});

		await expect(getLatestUsableHumorFlavorForContext(context as never)).rejects.toMatchObject({
			statusCode: 404,
			message: "No usable humor flavor found",
		});
	});
});
