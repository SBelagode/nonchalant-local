const DEFAULT_TOP_K = 20;

type OAuthTokenResponse = {
	access_token?: string;
};

function requiredEnv(name: string): string {
	const value = process.env[name]?.trim();
	if (!value) {
		throw new Error(`Missing required environment variable: ${name}`);
	}
	return value;
}

function getStudentBrainApiUrl(): string {
	return requiredEnv("STUDENT_BRAIN_API_URL").replace(/\/+$/, "");
}

// The Student Brain API protects its endpoints with short-lived OAuth access
// tokens, so exchange the client credentials for one before every retrieval.
async function getStudentBrainAccessToken(apiUrl: string): Promise<string> {
	const response = await fetch(`${apiUrl}/v1/oauth/token`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			grant_type: "client_credentials",
			client_id: requiredEnv("STUDENT_BRAIN_CLIENT_ID"),
			client_secret: requiredEnv("STUDENT_BRAIN_CLIENT_SECRET"),
		}),
	});
	if (!response.ok) {
		throw new Error(`Student Brain token request failed with status ${response.status}`);
	}
	const tokenResponse = (await response.json()) as OAuthTokenResponse;
	const accessToken = tokenResponse.access_token;
	if (!accessToken) {
		throw new Error("Student Brain token response did not include an access_token");
	}
	return accessToken;
}

// Returns the raw prompt-time-retrieval response body, verbatim, so the prompt
// receives the exact JSON the Student Brain API produced with no reshaping.
export async function getStudentBrainOutputText(topK: number = DEFAULT_TOP_K): Promise<string> {
	const apiUrl = getStudentBrainApiUrl();
	const accessToken = await getStudentBrainAccessToken(apiUrl);
	const response = await fetch(`${apiUrl}/v1/prompt-time-retrieval`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${accessToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			operation: "metrics",
			topK: topK,
		}),
	});
	if (!response.ok) {
		throw new Error(`Student Brain prompt-time retrieval failed with status ${response.status}`);
	}
	return await response.text();
}

// ---------------------------------------------------------------------------
// NEW: the six additional retrieval variables.
// Same auth flow as getStudentBrainOutputText above, just passing extra
// params (sortBy / memoryType) through to the same "metrics" operation.
// ---------------------------------------------------------------------------

export type StudentBrainSortBy = "velocity" | "volume" | "recentlyAdded";
export type StudentBrainMemoryType = "active" | "persistent" | "dormant";

async function fetchStudentBrainMetrics(
	extraParams: Record<string, unknown>,
	topK: number,
): Promise<string> {
	const apiUrl = getStudentBrainApiUrl();
	const accessToken = await getStudentBrainAccessToken(apiUrl);
	const response = await fetch(`${apiUrl}/v1/prompt-time-retrieval`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${accessToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			operation: "metrics",
			topK: topK,
			...extraParams,
		}),
	});
	if (!response.ok) {
		throw new Error(
			`Student Brain prompt-time retrieval failed with status ${response.status} (params: ${JSON.stringify(extraParams)})`,
		);
	}
	return await response.text();
}

// ${topByVelocity}
export async function getTopByVelocityText(topK: number = DEFAULT_TOP_K): Promise<string> {
	return fetchStudentBrainMetrics({ sortBy: "velocity" }, topK);
}

// ${topByVolume}
export async function getTopByVolumeText(topK: number = DEFAULT_TOP_K): Promise<string> {
	return fetchStudentBrainMetrics({ sortBy: "volume" }, topK);
}

// ${recentlyAdded}
export async function getRecentlyAddedText(topK: number = DEFAULT_TOP_K): Promise<string> {
	return fetchStudentBrainMetrics({ sortBy: "recentlyAdded" }, topK);
}

// ${activeMemories}
export async function getActiveMemoriesText(topK: number = DEFAULT_TOP_K): Promise<string> {
	return fetchStudentBrainMetrics({ memoryType: "active" }, topK);
}

// ${persistentMemories}
export async function getPersistentMemoriesText(topK: number = DEFAULT_TOP_K): Promise<string> {
	return fetchStudentBrainMetrics({ memoryType: "persistent" }, topK);
}

// ${dormantMemories}
export async function getDormantMemoriesText(topK: number = DEFAULT_TOP_K): Promise<string> {
	return fetchStudentBrainMetrics({ memoryType: "dormant" }, topK);
}
