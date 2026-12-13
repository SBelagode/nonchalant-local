import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createError, getQuery } from "h3";

type StudyEnvironment = "production" | "staging";

type StudyRow = {
	id: number;
	slug: string | null;
	description: string | null;
	start_datetime_utc: string | null;
	end_datetime_utc: string | null;
	created_datetime_utc: string;
	is_private: boolean;
};

type StudyResponse = StudyRow & {
	caption_count: number;
	rated_caption_count: number;
};

type StudyCaptionMappingRow = {
	id: number;
	study_id: number;
	caption_id: string;
};

type StudyCaptionMetricEventRow = {
	id: number;
	study_caption_mapping_id: number | null;
};

type StudyCaptionMetricEventTable = "study_caption_navigation_events" | "study_caption_vote_events";

const NEW_INTERFACE_MIN_STUDY_ID_BY_ENVIRONMENT: Record<StudyEnvironment, number> = {
	staging: 7,
	production: 22,
};

function normalizeStudyEnvironment(value: string | undefined): StudyEnvironment | null {
	const normalized = value?.trim().toLowerCase();

	if (normalized === "production" || normalized === "prod") {
		return "production";
	}

	if (normalized === "staging" || normalized === "stage") {
		return "staging";
	}

	return null;
}

function resolveStudyEnvironment(): StudyEnvironment {
	for (const value of [
		process.env.STUDY_INTERFACE_ENVIRONMENT,
		process.env.APP_STAGE,
		process.env.SST_STAGE,
		process.env.STAGE,
	]) {
		const environment = normalizeStudyEnvironment(value);
		if (environment) {
			return environment;
		}
	}

	const baseDomain = process.env.BASE_DOMAIN?.trim().toLowerCase();
	if (baseDomain === "almostcrackd.ai") {
		return "staging";
	}

	if (baseDomain === "crackd.ai") {
		return "production";
	}

	return "production";
}

function resolveNewInterfaceMinStudyId(): number {
	const configuredValue = process.env.STUDY_INTERFACE_MIN_STUDY_ID?.trim();

	if (configuredValue) {
		const configuredMinStudyId = Number(configuredValue);

		if (!Number.isInteger(configuredMinStudyId) || configuredMinStudyId < 1) {
			throw new Error("STUDY_INTERFACE_MIN_STUDY_ID must be a positive integer");
		}

		return configuredMinStudyId;
	}

	return NEW_INTERFACE_MIN_STUDY_ID_BY_ENVIRONMENT[resolveStudyEnvironment()];
}

function incrementCount(counts: Map<number, number>, id: number) {
	counts.set(id, (counts.get(id) ?? 0) + 1);
}

async function fetchRatedCaptionCounts(
	supabase: SupabaseClient,
	tableName: StudyCaptionMetricEventTable,
	profileId: string,
	studyIdByMappingId: Map<number, number>,
) {
	const ratedCountByStudy = new Map<number, number>();

	if (studyIdByMappingId.size === 0) {
		return ratedCountByStudy;
	}

	const countedMappingIds = new Set<number>();
	const pageSize = 1000;
	let pageStart = 0;

	while (true) {
		const pageEnd = pageStart + pageSize - 1;
		const { data: metricEvents, error: metricEventsError } = await supabase
			.from(tableName)
			.select("id, study_caption_mapping_id")
			.eq("profile_id", profileId)
			.order("id", { ascending: true })
			.range(pageStart, pageEnd);

		if (metricEventsError) {
			throw metricEventsError;
		}

		if (!metricEvents || metricEvents.length === 0) {
			break;
		}

		for (const metricEvent of metricEvents as StudyCaptionMetricEventRow[]) {
			if (metricEvent.study_caption_mapping_id == null) {
				continue;
			}

			if (countedMappingIds.has(metricEvent.study_caption_mapping_id)) {
				continue;
			}
			countedMappingIds.add(metricEvent.study_caption_mapping_id);

			const studyId = studyIdByMappingId.get(metricEvent.study_caption_mapping_id);
			if (studyId == null) {
				continue;
			}

			incrementCount(ratedCountByStudy, studyId);
		}

		if (metricEvents.length < pageSize) {
			break;
		}

		pageStart += pageSize;
	}

	return ratedCountByStudy;
}

export default defineEventHandler(async (event) => {
	try {
		const { email } = getQuery(event);
		const emailValue = Array.isArray(email) ? email[0] : email;

		if (typeof emailValue !== "string" || emailValue.trim().length === 0) {
			throw createError({
				statusCode: 400,
				statusMessage: "Bad Request",
				message: "Missing or invalid email query parameter",
			});
		}

		const supabaseUrl = process.env.SUPABASE_URL;
		const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

		if (!supabaseUrl || !supabaseKey) {
			throw createError({
				statusCode: 500,
				statusMessage: "Server Error",
				message: "SUPABASE_SERVICE_ROLE_KEY is required for /studies",
			});
		}

		const supabase = createClient(supabaseUrl, supabaseKey);
		const normalizedEmail = emailValue.trim().toLowerCase();

		const { data: profile, error: profileError } = await supabase
			.from("profiles")
			.select("id")
			.eq("email", normalizedEmail)
			.maybeSingle();

		if (profileError) {
			throw profileError;
		}

		if (!profile) {
			throw createError({
				statusCode: 404,
				statusMessage: "Not Found",
				message: `No profile found for email ${normalizedEmail}`,
			});
		}

		const { data: studies, error: studiesError } = await supabase.from("studies").select();

		if (studiesError) {
			throw studiesError;
		}

		if (!studies || studies.length === 0) {
			return [];
		}

		const studyIds = studies.map((study) => study.id);
		const newInterfaceMinStudyId = resolveNewInterfaceMinStudyId();

		const captionCountByStudy = new Map<number, number>();
		const studyIdByVoteMappingId = new Map<number, number>();
		const studyIdByNavigationMappingId = new Map<number, number>();

		const mappingPageSize = 1000;
		let mappingPageStart = 0;

		// PostgREST responses are capped; page through all mappings for accurate counts.
		while (true) {
			const mappingPageEnd = mappingPageStart + mappingPageSize - 1;
			const { data: mappings, error: mappingsError } = await supabase
				.from("study_caption_mappings")
				.select("id, study_id, caption_id")
				.in("study_id", studyIds)
				.order("id", { ascending: true })
				.range(mappingPageStart, mappingPageEnd);

			if (mappingsError) {
				throw mappingsError;
			}

			if (!mappings || mappings.length === 0) {
				break;
			}

			for (const mapping of mappings as StudyCaptionMappingRow[]) {
				incrementCount(captionCountByStudy, mapping.study_id);

				if (mapping.study_id >= newInterfaceMinStudyId) {
					studyIdByNavigationMappingId.set(mapping.id, mapping.study_id);
				} else {
					studyIdByVoteMappingId.set(mapping.id, mapping.study_id);
				}
			}

			if (mappings.length < mappingPageSize) {
				break;
			}

			mappingPageStart += mappingPageSize;
		}

		const ratedCountByStudy = new Map<number, number>();

		const voteCountsByStudy = await fetchRatedCaptionCounts(
			supabase,
			"study_caption_vote_events",
			profile.id,
			studyIdByVoteMappingId,
		);

		for (const [studyId, ratedCaptionCount] of voteCountsByStudy) {
			ratedCountByStudy.set(studyId, ratedCaptionCount);
		}

		const navigationCountsByStudy = await fetchRatedCaptionCounts(
			supabase,
			"study_caption_navigation_events",
			profile.id,
			studyIdByNavigationMappingId,
		);

		for (const [studyId, ratedCaptionCount] of navigationCountsByStudy) {
			ratedCountByStudy.set(studyId, ratedCaptionCount);
		}

		return studies.map((study) => ({
			...(study as StudyRow),
			caption_count: captionCountByStudy.get(study.id) ?? 0,
			rated_caption_count: ratedCountByStudy.get(study.id) ?? 0,
		})) as StudyResponse[];
	} catch (error: unknown) {
		console.error("Error fetching studies:", error);
		const e = error as Partial<{
			statusCode: number;
			statusMessage: string;
			message: string;
			data: unknown;
		}> &
			Error;
		throw createError({
			statusCode: e?.statusCode || 500,
			statusMessage: e?.statusMessage || "Server Error",
			message: e?.message || "Unexpected error",
			data: e?.data,
		});
	}
});
