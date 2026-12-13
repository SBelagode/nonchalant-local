// Port of nonchalant's src/utils/get-student-brain-output.ts so that
// ${studentBrainOutput} resolves identically here and in the production
// pipeline: same OAuth exchange, same endpoint, same verbatim JSON body.
const DEFAULT_TOP_K = 20

type OAuthTokenResponse = {
  access_token?: string
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim()

  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`)
  }

  return value
}

// The Student Brain API protects its endpoints with short-lived OAuth access
// tokens, so exchange the client credentials for one before every retrieval.
async function getStudentBrainAccessToken(apiUrl: string): Promise<string> {
  const response = await fetch(`${apiUrl}/v1/oauth/token`, {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: requiredEnv('STUDENT_BRAIN_CLIENT_ID'),
      client_secret: requiredEnv('STUDENT_BRAIN_CLIENT_SECRET'),
    }),
  })

  if (!response.ok) {
    throw new Error(`Student Brain token request failed with status ${response.status}`)
  }

  const tokenResponse = (await response.json()) as OAuthTokenResponse
  const accessToken = tokenResponse.access_token

  if (!accessToken) {
    throw new Error('Student Brain token response did not include an access_token')
  }

  return accessToken
}

// Returns the raw prompt-time-retrieval response body, verbatim, so the prompt
// receives the exact JSON the Student Brain API produced with no reshaping.
export async function matrixGetStudentBrainOutputText(
  topK: number = DEFAULT_TOP_K
): Promise<string> {
  const apiUrl = requiredEnv('STUDENT_BRAIN_API_URL').replace(/\/+$/, '')
  const accessToken = await getStudentBrainAccessToken(apiUrl)

  const response = await fetch(`${apiUrl}/v1/prompt-time-retrieval`, {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      operation: 'metrics',
      topK: topK,
    }),
  })

  if (!response.ok) {
    throw new Error(`Student Brain prompt-time retrieval failed with status ${response.status}`)
  }

  return await response.text()
}

function getStudentBrainApiUrl(): string {
  return requiredEnv('STUDENT_BRAIN_API_URL').replace(/\/+$/, '')
}

export type matrixStudentBrainSortBy = 'velocity' | 'volume' | 'recentlyAdded'
export type matrixStudentBrainMemoryType = 'active' | 'persistent' | 'dormant'

async function fetchStudentBrainMetrics(
  extraParams: Record<string, unknown>,
  topK: number
): Promise<string> {
  const apiUrl = getStudentBrainApiUrl()
  const accessToken = await getStudentBrainAccessToken(apiUrl)

  const response = await fetch(`${apiUrl}/v1/prompt-time-retrieval`, {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      operation: 'metrics',
      topK: topK,
      ...extraParams,
    }),
  })

  if (!response.ok) {
    throw new Error(
      `Student Brain prompt-time retrieval failed with status ${response.status} (params: ${JSON.stringify(extraParams)})`
    )
  }

  return await response.text()
}

// ${topByVelocity}
export async function matrixGetTopByVelocityText(topK: number = DEFAULT_TOP_K): Promise<string> {
  return fetchStudentBrainMetrics({ sortBy: 'velocity' }, topK)
}

// ${topByVolume}
export async function matrixGetTopByVolumeText(topK: number = DEFAULT_TOP_K): Promise<string> {
  return fetchStudentBrainMetrics({ sortBy: 'volume' }, topK)
}

// ${recentlyAdded}
export async function matrixGetRecentlyAddedText(topK: number = DEFAULT_TOP_K): Promise<string> {
  return fetchStudentBrainMetrics({ sortBy: 'recentlyAdded' }, topK)
}

// ${activeMemories}
export async function matrixGetActiveMemoriesText(topK: number = DEFAULT_TOP_K): Promise<string> {
  return fetchStudentBrainMetrics({ memoryType: 'active' }, topK)
}

// ${persistentMemories}
export async function matrixGetPersistentMemoriesText(
  topK: number = DEFAULT_TOP_K
): Promise<string> {
  return fetchStudentBrainMetrics({ memoryType: 'persistent' }, topK)
}

// ${dormantMemories}
export async function matrixGetDormantMemoriesText(topK: number = DEFAULT_TOP_K): Promise<string> {
  return fetchStudentBrainMetrics({ memoryType: 'dormant' }, topK)
}
