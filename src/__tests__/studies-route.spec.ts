import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockCreateClient = jest.fn();
const mockCreateError = jest.fn(
	(input: { statusCode?: number; statusMessage?: string; message?: string; data?: unknown }) =>
		Object.assign(new Error(input.message ?? input.statusMessage ?? "Error"), input),
);
const mockGetQuery = jest.fn();

jest.mock("@supabase/supabase-js", () => ({
	__esModule: true,
	createClient: (...args: unknown[]) => mockCreateClient(...args),
}));

jest.mock("h3", () => ({
	createError: (...args: Parameters<typeof mockCreateError>) => mockCreateError(...args),
	getQuery: (...args: Parameters<typeof mockGetQuery>) => mockGetQuery(...args),
}));

(globalThis as unknown as { defineEventHandler: unknown }).defineEventHandler = (
	handler: unknown,
) => handler;

type StudyRow = {
	id: number;
	slug: string | null;
	description: string | null;
	start_datetime_utc: string | null;
	end_datetime_utc: string | null;
	created_datetime_utc: string;
	is_private: boolean;
};

type StudyCaptionMappingRow = {
	id: number;
	study_id: number;
	caption_id: string;
};

type StudyCaptionMetricEventRow = {
	id: number;
	profile_id: string;
	study_caption_mapping_id: number | null;
};

function study(id: number, isPrivate = false): StudyRow {
	return {
		id,
		slug: `study-${id}`,
		description: null,
		start_datetime_utc: null,
		end_datetime_utc: null,
		created_datetime_utc: "2026-04-29T00:00:00.000Z",
		is_private: isPrivate,
	};
}

function pageRows<T>(rows: T[], from: number, to: number) {
	return rows.slice(from, to + 1);
}

function buildSupabaseMock({
	profileId,
	studies,
	mappings,
	voteEvents,
	navigationEvents,
}: {
	profileId: string;
	studies: StudyRow[];
	mappings: StudyCaptionMappingRow[];
	voteEvents: StudyCaptionMetricEventRow[];
	navigationEvents: StudyCaptionMetricEventRow[];
}) {
	const from = jest.fn((tableName: string) => {
		if (tableName === "profiles") {
			return {
				select: jest.fn(() => ({
					eq: jest.fn(() => ({
						maybeSingle: jest.fn(async () => ({
							data: { id: profileId },
							error: null,
						})),
					})),
				})),
			};
		}

		if (tableName === "studies") {
			return {
				select: jest.fn(async () => ({ data: studies, error: null })),
			};
		}

		if (tableName === "study_caption_mappings") {
			return {
				select: jest.fn(() => ({
					in: jest.fn((_column: string, studyIds: number[]) => ({
						order: jest.fn(() => ({
							range: jest.fn(async (fromIndex: number, toIndex: number) => ({
								data: pageRows(
									mappings.filter((mapping) => studyIds.includes(mapping.study_id)),
									fromIndex,
									toIndex,
								),
								error: null,
							})),
						})),
					})),
				})),
			};
		}

		if (
			tableName === "study_caption_vote_events" ||
			tableName === "study_caption_navigation_events"
		) {
			const rows = tableName === "study_caption_vote_events" ? voteEvents : navigationEvents;

			return {
				select: jest.fn(() => ({
					eq: jest.fn((_column: string, value: string) => ({
						order: jest.fn(() => ({
							range: jest.fn(async (fromIndex: number, toIndex: number) => ({
								data: pageRows(
									rows.filter((row) => row.profile_id === value),
									fromIndex,
									toIndex,
								),
								error: null,
							})),
						})),
					})),
				})),
			};
		}

		throw new Error(`Unexpected table: ${tableName}`);
	});

	return { from };
}

async function loadHandler() {
	const { default: handler } = await import("../routes/studies.get");
	return handler as (event: unknown) => Promise<unknown>;
}

describe("/studies route", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		process.env.SUPABASE_URL = "https://test.supabase.co";
		process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
		process.env.APP_STAGE = "";
		process.env.BASE_DOMAIN = "";
		process.env.STAGE = "";
		process.env.SST_STAGE = "";
		process.env.STUDY_INTERFACE_ENVIRONMENT = "";
		process.env.STUDY_INTERFACE_MIN_STUDY_ID = "";
		mockGetQuery.mockReturnValue({ email: " User@Example.com " });
	});

	it("uses vote events for old studies and navigation events for staging new-interface studies", async () => {
		process.env.BASE_DOMAIN = "almostcrackd.ai";
		const supabase = buildSupabaseMock({
			profileId: "profile-1",
			studies: [study(6), study(7, true)],
			mappings: [
				{ id: 10, study_id: 6, caption_id: "old-1" },
				{ id: 11, study_id: 6, caption_id: "old-2" },
				{ id: 20, study_id: 7, caption_id: "new-1" },
				{ id: 21, study_id: 7, caption_id: "new-2" },
			],
			voteEvents: [
				{ id: 1, profile_id: "profile-1", study_caption_mapping_id: 10 },
				{ id: 2, profile_id: "profile-1", study_caption_mapping_id: 10 },
				{ id: 3, profile_id: "profile-1", study_caption_mapping_id: 20 },
				{ id: 4, profile_id: "other-profile", study_caption_mapping_id: 11 },
			],
			navigationEvents: [
				{ id: 11, profile_id: "profile-1", study_caption_mapping_id: 11 },
				{ id: 12, profile_id: "profile-1", study_caption_mapping_id: 20 },
				{ id: 13, profile_id: "profile-1", study_caption_mapping_id: 20 },
				{ id: 14, profile_id: "profile-1", study_caption_mapping_id: 21 },
			],
		});
		mockCreateClient.mockReturnValue(supabase);

		const handler = await loadHandler();
		const result = await handler({});

		expect(result).toEqual([
			{
				...study(6),
				caption_count: 2,
				rated_caption_count: 1,
			},
			{
				...study(7, true),
				caption_count: 2,
				rated_caption_count: 2,
			},
		]);
		expect(supabase.from).toHaveBeenCalledWith("study_caption_vote_events");
		expect(supabase.from).toHaveBeenCalledWith("study_caption_navigation_events");
	});

	it("uses production's new-interface threshold when deployed to the production domain", async () => {
		process.env.BASE_DOMAIN = "crackd.ai";
		const supabase = buildSupabaseMock({
			profileId: "profile-1",
			studies: [study(21), study(22)],
			mappings: [
				{ id: 210, study_id: 21, caption_id: "old-1" },
				{ id: 211, study_id: 21, caption_id: "old-2" },
				{ id: 220, study_id: 22, caption_id: "new-1" },
				{ id: 221, study_id: 22, caption_id: "new-2" },
			],
			voteEvents: [
				{ id: 1, profile_id: "profile-1", study_caption_mapping_id: 210 },
				{ id: 2, profile_id: "profile-1", study_caption_mapping_id: 211 },
				{ id: 3, profile_id: "profile-1", study_caption_mapping_id: 220 },
			],
			navigationEvents: [
				{ id: 11, profile_id: "profile-1", study_caption_mapping_id: 210 },
				{ id: 12, profile_id: "profile-1", study_caption_mapping_id: 220 },
				{ id: 13, profile_id: "profile-1", study_caption_mapping_id: 221 },
			],
		});
		mockCreateClient.mockReturnValue(supabase);

		const handler = await loadHandler();
		const result = await handler({});

		expect(result).toEqual([
			{
				...study(21),
				caption_count: 2,
				rated_caption_count: 2,
			},
			{
				...study(22),
				caption_count: 2,
				rated_caption_count: 2,
			},
		]);
	});
});
