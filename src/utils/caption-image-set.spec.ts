import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockGetImageForContext = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockGenerateCaptionsForImageForContext =
	jest.fn<(...args: unknown[]) => Promise<Array<{ id: string }>>>();
const mockGetLatestUsableHumorFlavorForContext = jest.fn<(...args: unknown[]) => Promise<number>>();
const mockGetHumorFlavorIdFromSlugForContext = jest.fn<(...args: unknown[]) => Promise<number>>();
const mockNormalizeCaptionTopics = jest.fn<(...args: unknown[]) => string[]>();
const mockBuildActorInsertFields = jest.fn((context: { clientId?: string; userId?: string }) =>
	context.clientId
		? {
				created_by_user_id: null,
				modified_by_user_id: null,
				created_by_client_id: context.clientId,
				modified_by_client_id: context.clientId,
			}
		: {
				created_by_user_id: context.userId,
				modified_by_user_id: context.userId,
			},
);
const mockCreateError = jest.fn(
	(input: { statusCode?: number; statusMessage?: string; message?: string; data?: unknown }) =>
		Object.assign(new Error(input.message ?? input.statusMessage ?? "Error"), input),
);

jest.mock("h3", () => ({
	createError: (...args: Parameters<typeof mockCreateError>) => mockCreateError(...args),
}));

jest.mock("~/utils/get-image", () => ({
	getImageForContext: (...args: unknown[]) => mockGetImageForContext(...args),
}));

jest.mock("~/utils/generate-captions", () => ({
	normalizeCaptionTopics: (...args: unknown[]) => mockNormalizeCaptionTopics(...args),
	generateCaptionsForImageForContext: (...args: unknown[]) =>
		mockGenerateCaptionsForImageForContext(...args),
}));

jest.mock("~/utils/get-latest-usable-humor-flavor", () => ({
	getLatestUsableHumorFlavorForContext: (...args: unknown[]) =>
		mockGetLatestUsableHumorFlavorForContext(...args),
}));

jest.mock("~/utils/get-humor-flavor-id-from-slug", () => ({
	getHumorFlavorIdFromSlugForContext: (...args: unknown[]) =>
		mockGetHumorFlavorIdFromSlugForContext(...args),
}));

jest.mock("~/utils/request-actor-fields", () => ({
	buildActorInsertFields: (...args: Parameters<typeof mockBuildActorInsertFields>) =>
		mockBuildActorInsertFields(...args),
}));

function makeInsertBuilder(data: unknown) {
	const maybeSingle = jest.fn(async () => ({ data, error: null }));
	const select = jest.fn(() => ({ maybeSingle }));
	const insert = jest.fn(() => ({ select }));
	return { insert, select, maybeSingle };
}

function makeSupabaseMock(mappedImageIds = ["image-1", "image-2"]) {
	const studyImageSetBuilder = makeInsertBuilder({ id: 11 });
	const studyBuilder = makeInsertBuilder({ id: 22 });
	const mappingInsert = jest.fn(async () => ({ error: null }));
	const mappingEq = jest.fn(async () => ({
		data: mappedImageIds.map((imageId) => ({ image_id: imageId })),
		error: null,
	}));
	const mappingSelect = jest.fn(() =>
		Object.assign(
			Promise.resolve({
				data: mappedImageIds.map((imageId) => ({ image_id: imageId })),
				error: null,
			}),
			{ eq: mappingEq },
		),
	);
	const mappingBuilder = { insert: mappingInsert, select: mappingSelect };
	const from = jest.fn((tableName: string) => {
		if (tableName === "study_image_sets") {
			return studyImageSetBuilder;
		}
		if (tableName === "study_image_set_image_mappings") {
			return mappingBuilder;
		}
		if (tableName === "studies") {
			return studyBuilder;
		}
		throw new Error(`Unexpected table ${tableName}`);
	});

	return {
		supabase: { from, auth: {} },
		studyImageSetBuilder,
		studyBuilder,
		mappingInsert,
		mappingSelect,
		mappingEq,
	};
}

describe("caption image set helper", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		jest.useFakeTimers();
		jest.setSystemTime(new Date("2026-06-29T10:00:00.000Z"));
		mockNormalizeCaptionTopics.mockImplementation((topics) =>
			Array.isArray(topics) ? topics : [],
		);
		mockGetImageForContext.mockResolvedValue({ id: "image" });
		mockGetLatestUsableHumorFlavorForContext.mockResolvedValue(7);
		mockGetHumorFlavorIdFromSlugForContext.mockResolvedValue(8);
		mockGenerateCaptionsForImageForContext
			.mockResolvedValueOnce([{ id: "caption-1" }])
			.mockResolvedValueOnce([{ id: "caption-2" }]);
	});

	afterEach(() => {
		jest.useRealTimers();
	});

	it("creates a daily image set and study, then generates captions for existing images", async () => {
		const { createCaptionImageSetForContext } = await import("./caption-image-set");
		const supabaseMock = makeSupabaseMock();
		const context = {
			type: "machine",
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["captions:write"],
			supabase: supabaseMock.supabase,
		};

		await expect(
			createCaptionImageSetForContext(context, {
				imageIds: ["image-1", "image-2"],
				topics: ["campus"],
			}),
		).resolves.toEqual({
			studyImageSetId: 11,
			imageSetSlug: "2026-06-29-image-set",
			studyId: 22,
			studySlug: "2026-06-29",
			studyStartDatetimeUtc: "2026-06-29T10:00:00Z",
			studyEndDatetimeUtc: "2026-06-30T10:00:00Z",
			humorFlavorId: 7,
			imageIds: ["image-1", "image-2"],
			captionIds: ["caption-1", "caption-2"],
			errors: [],
		});

		expect(mockGetImageForContext).toHaveBeenCalledTimes(2);
		expect(supabaseMock.studyImageSetBuilder.insert).toHaveBeenCalledWith({
			slug: "2026-06-29-image-set",
			description: "Image caption batch with 2 source images.",
			created_by_user_id: null,
			modified_by_user_id: null,
			created_by_client_id: "ncl_machine",
			modified_by_client_id: "ncl_machine",
		});
		expect(supabaseMock.mappingInsert).toHaveBeenCalledWith([
			{
				study_image_set_id: 11,
				image_id: "image-1",
				created_by_user_id: null,
				modified_by_user_id: null,
				created_by_client_id: "ncl_machine",
				modified_by_client_id: "ncl_machine",
			},
			{
				study_image_set_id: 11,
				image_id: "image-2",
				created_by_user_id: null,
				modified_by_user_id: null,
				created_by_client_id: "ncl_machine",
				modified_by_client_id: "ncl_machine",
			},
		]);
		expect(supabaseMock.studyBuilder.insert).toHaveBeenCalledWith({
			slug: "2026-06-29",
			description: "Image caption batch for 2026-06-29",
			is_hidden: false,
			start_datetime_utc: "2026-06-29T10:00:00Z",
			end_datetime_utc: "2026-06-30T10:00:00Z",
			created_by_user_id: null,
			modified_by_user_id: null,
			created_by_client_id: "ncl_machine",
			modified_by_client_id: "ncl_machine",
		});
		expect(mockGenerateCaptionsForImageForContext).toHaveBeenCalledWith(context, {
			imageId: "image-1",
			studyId: 22,
			humorFlavorId: 7,
			topics: ["campus"],
		});
		expect(mockGenerateCaptionsForImageForContext).toHaveBeenCalledWith(context, {
			imageId: "image-2",
			studyId: 22,
			humorFlavorId: 7,
			topics: ["campus"],
		});
	});

	it("creates an image set without creating a study or captions", async () => {
		const { createImageSetForContext } = await import("./caption-image-set");
		const supabaseMock = makeSupabaseMock();
		const context = {
			type: "machine",
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["captions:write"],
			supabase: supabaseMock.supabase,
		};

		await expect(
			createImageSetForContext(context, {
				imageIds: ["image-1", "image-2"],
				slug: "custom-image-set",
				description: "Custom image set",
			}),
		).resolves.toEqual({
			studyImageSetId: 11,
			imageSetSlug: "custom-image-set",
			imageIds: ["image-1", "image-2"],
		});

		expect(supabaseMock.studyImageSetBuilder.insert).toHaveBeenCalledWith({
			slug: "custom-image-set",
			description: "Custom image set",
			created_by_user_id: null,
			modified_by_user_id: null,
			created_by_client_id: "ncl_machine",
			modified_by_client_id: "ncl_machine",
		});
		expect(supabaseMock.mappingInsert).toHaveBeenCalled();
		expect(supabaseMock.studyBuilder.insert).not.toHaveBeenCalled();
		expect(mockGenerateCaptionsForImageForContext).not.toHaveBeenCalled();
	});

	it("creates a study with custom dates and visibility", async () => {
		const { createStudyForContext } = await import("./caption-image-set");
		const supabaseMock = makeSupabaseMock();
		const context = {
			type: "machine",
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["captions:write"],
			supabase: supabaseMock.supabase,
		};

		await expect(
			createStudyForContext(context, {
				startDatetimeUtc: "2026-07-13T12:00:00Z",
				endDatetimeUtc: "2026-07-14T12:00:00Z",
				slug: "custom-study",
				description: "Custom study",
				isHidden: true,
			}),
		).resolves.toEqual({
			studyId: 22,
			studySlug: "custom-study",
			studyStartDatetimeUtc: "2026-07-13T12:00:00Z",
			studyEndDatetimeUtc: "2026-07-14T12:00:00Z",
		});

		expect(supabaseMock.studyBuilder.insert).toHaveBeenCalledWith({
			slug: "custom-study",
			description: "Custom study",
			is_hidden: true,
			start_datetime_utc: "2026-07-13T12:00:00Z",
			end_datetime_utc: "2026-07-14T12:00:00Z",
			created_by_user_id: null,
			modified_by_user_id: null,
			created_by_client_id: "ncl_machine",
			modified_by_client_id: "ncl_machine",
		});
	});

	it("normalizes a default study body to a 24 hour window", async () => {
		const { normalizeCreateStudyBody } = await import("./caption-image-set");

		expect(normalizeCreateStudyBody({}, new Date("2026-07-13T12:00:00.000Z"))).toEqual({
			startDatetimeUtc: "2026-07-13T12:00:00Z",
			endDatetimeUtc: "2026-07-14T12:00:00Z",
			slug: "2026-07-13",
			description: "Image caption batch for 2026-07-13",
			isHidden: false,
		});
	});

	it.each([
		["startDatetimeUtc", true],
		["startDatetimeUtc", 123],
		["startDatetimeUtc", ""],
		["startDatetimeUtc", null],
		["endDatetimeUtc", true],
		["endDatetimeUtc", 123],
		["endDatetimeUtc", ""],
		["endDatetimeUtc", null],
	])("rejects malformed study datetime %s=%p", async (fieldName, value) => {
		const { normalizeCreateStudyBody } = await import("./caption-image-set");

		expect(() =>
			normalizeCreateStudyBody({
				[fieldName]: value,
			}),
		).toThrow(`${fieldName} must be a non-empty string`);
	});

	it("rejects study windows where the end is not after the start", async () => {
		const { normalizeCreateStudyBody } = await import("./caption-image-set");

		expect(() =>
			normalizeCreateStudyBody({
				startDatetimeUtc: "2026-07-14T12:00:00Z",
				endDatetimeUtc: "2026-07-13T12:00:00Z",
			}),
		).toThrow("endDatetimeUtc must be after startDatetimeUtc");
	});

	it("allows studyImageSetId to be omitted and validates it when included", async () => {
		const { normalizeGenerateCaptionsForImageSetBody } = await import("./caption-image-set");

		expect(
			normalizeGenerateCaptionsForImageSetBody({
				imageId: "image-1",
				studyId: 22,
				humorFlavorSlug: "dry-campus-roasts",
			}),
		).toEqual({
			imageId: "image-1",
			studyId: 22,
			humorFlavorSlug: "dry-campus-roasts",
			topics: [],
		});
		expect(
			normalizeGenerateCaptionsForImageSetBody({
				studyImageSetId: 11,
				studyId: 22,
				humorFlavorSlug: "dry-campus-roasts",
			}),
		).toEqual({
			studyImageSetId: 11,
			studyId: 22,
			humorFlavorSlug: "dry-campus-roasts",
			topics: [],
		});

		for (const studyImageSetId of [null, 0, -1, 1.5, "11"]) {
			expect(() =>
				normalizeGenerateCaptionsForImageSetBody({
					studyImageSetId,
					studyId: 22,
					humorFlavorSlug: "dry-campus-roasts",
				}),
			).toThrow("studyImageSetId must be a positive integer");
		}
	});

	it("allows humorFlavorSlug to be omitted when an imageId is provided", async () => {
		const { normalizeGenerateCaptionsForImageSetBody } = await import("./caption-image-set");

		expect(
			normalizeGenerateCaptionsForImageSetBody({
				imageId: "241997d3-30b5-488f-86ef-edb39fad8725",
			}),
		).toEqual({
			imageId: "241997d3-30b5-488f-86ef-edb39fad8725",
			topics: [],
		});
		expect(
			normalizeGenerateCaptionsForImageSetBody({
				studyImageSetId: 11,
			}),
		).toEqual({
			studyImageSetId: 11,
			topics: [],
		});

		expect(() =>
			normalizeGenerateCaptionsForImageSetBody({
				imageId: "image-1",
				humorFlavorSlug: "",
			}),
		).toThrow("humorFlavorSlug must be a non-empty string");
	});

	it("requires either imageId or studyImageSetId", async () => {
		const { normalizeGenerateCaptionsForImageSetBody } = await import("./caption-image-set");

		expect(() =>
			normalizeGenerateCaptionsForImageSetBody({
				studyId: 22,
			}),
		).toThrow("imageId or studyImageSetId must be provided");
		expect(() =>
			normalizeGenerateCaptionsForImageSetBody({
				imageId: "image-1",
				studyImageSetId: 11,
			}),
		).toThrow("imageId and studyImageSetId cannot both be provided");
	});

	it("allows studyId to be omitted and validates it when included", async () => {
		const { normalizeGenerateCaptionsForImageSetBody } = await import("./caption-image-set");

		expect(
			normalizeGenerateCaptionsForImageSetBody({
				studyImageSetId: 11,
				humorFlavorSlug: "dry-campus-roasts",
			}),
		).toEqual({
			studyImageSetId: 11,
			humorFlavorSlug: "dry-campus-roasts",
			topics: [],
		});

		for (const studyId of [null, 0, -1, 1.5, "22"]) {
			expect(() =>
				normalizeGenerateCaptionsForImageSetBody({
					studyImageSetId: 11,
					studyId,
					humorFlavorSlug: "dry-campus-roasts",
				}),
			).toThrow("studyId must be a positive integer");
		}
	});

	it("generates captions without study mappings when studyId is omitted", async () => {
		const { generateCaptionsForImageSetForContext } = await import("./caption-image-set");
		const supabaseMock = makeSupabaseMock(["image-1", "image-2"]);
		const context = {
			type: "machine",
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["captions:write"],
			supabase: supabaseMock.supabase,
		};

		await expect(
			generateCaptionsForImageSetForContext(context, {
				studyImageSetId: 11,
				humorFlavorSlug: "dry-campus-roasts",
			}),
		).resolves.toEqual({
			studyImageSetId: 11,
			humorFlavorId: 8,
			humorFlavorSlug: "dry-campus-roasts",
			imageIds: ["image-1", "image-2"],
			captionIds: ["caption-1", "caption-2"],
			errors: [],
		});

		expect(mockGenerateCaptionsForImageForContext).toHaveBeenCalledWith(context, {
			imageId: "image-1",
			studyId: undefined,
			humorFlavorId: 8,
			topics: [],
		});
	});

	it("uses humor_flavor_mix for a direct image when humorFlavorSlug is omitted", async () => {
		const { generateCaptionsForImageSetForContext } = await import("./caption-image-set");
		const supabaseMock = makeSupabaseMock(["image-1", "image-2"]);
		const context = {
			type: "machine",
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["captions:write"],
			supabase: supabaseMock.supabase,
		};

		await expect(
			generateCaptionsForImageSetForContext(context, {
				imageId: "241997d3-30b5-488f-86ef-edb39fad8725",
				studyId: 22,
			}),
		).resolves.toEqual({
			imageId: "241997d3-30b5-488f-86ef-edb39fad8725",
			studyId: 22,
			imageIds: ["241997d3-30b5-488f-86ef-edb39fad8725"],
			captionIds: ["caption-1"],
			errors: [],
		});

		expect(mockGetHumorFlavorIdFromSlugForContext).not.toHaveBeenCalled();
		expect(mockGenerateCaptionsForImageForContext).toHaveBeenCalledWith(context, {
			imageId: "241997d3-30b5-488f-86ef-edb39fad8725",
			studyId: 22,
			topics: [],
		});
		expect(supabaseMock.mappingSelect).not.toHaveBeenCalled();
		expect(supabaseMock.mappingEq).not.toHaveBeenCalled();
	});

	it("generates captions for every image mapped to an image set", async () => {
		mockGenerateCaptionsForImageForContext
			.mockReset()
			.mockResolvedValueOnce([{ id: "caption-1" }])
			.mockRejectedValueOnce(new Error("caption failed"));
		mockNormalizeCaptionTopics.mockImplementation((topics) =>
			Array.isArray(topics) ? topics.map(String) : [],
		);
		const { generateCaptionsForImageSetForContext } = await import("./caption-image-set");
		const supabaseMock = makeSupabaseMock(["image-1", "image-2"]);
		const context = {
			type: "machine",
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["captions:write"],
			supabase: supabaseMock.supabase,
		};

		await expect(
			generateCaptionsForImageSetForContext(context, {
				studyImageSetId: 11,
				studyId: 22,
				humorFlavorSlug: "dry-campus-roasts",
				topics: ["campus"],
			}),
		).resolves.toEqual({
			studyImageSetId: 11,
			studyId: 22,
			humorFlavorId: 8,
			humorFlavorSlug: "dry-campus-roasts",
			imageIds: ["image-1", "image-2"],
			captionIds: ["caption-1"],
			errors: [
				{
					imageId: "image-2",
					stage: "caption",
					message: "caption failed",
				},
			],
		});

		expect(supabaseMock.mappingSelect).toHaveBeenCalledWith("image_id");
		expect(supabaseMock.mappingEq).toHaveBeenCalledWith("study_image_set_id", 11);
		expect(mockGetHumorFlavorIdFromSlugForContext).toHaveBeenCalledWith(
			context,
			"dry-campus-roasts",
		);
		expect(mockGenerateCaptionsForImageForContext).toHaveBeenCalledWith(context, {
			imageId: "image-1",
			studyId: 22,
			humorFlavorId: 8,
			topics: ["campus"],
		});
		expect(mockGenerateCaptionsForImageForContext).toHaveBeenCalledWith(context, {
			imageId: "image-2",
			studyId: 22,
			humorFlavorId: 8,
			topics: ["campus"],
		});
	});
});
