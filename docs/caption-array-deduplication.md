# Deduplicate a caption array

`POST /pipeline/deduplicate-caption-array` groups existing captions by semantic similarity.
It accepts a raw JSON array of caption UUIDs; no study is required. It returns
the groups directly in the HTTP response and does not modify captions or study mappings.

Send `Content-Type: application/json` and `Authorization: Bearer <token>`. Access
matches `/pipeline/deduplicate-study-captions`: user tokens must belong to a
superadmin, and machine tokens must have the `captions:write` scope.

Example request body:

```json
[
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
  "00000000-0000-4000-8000-000000000003",
  "00000000-0000-4000-8000-000000000004",
  "00000000-0000-4000-8000-000000000005"
]
```

Example `200 OK` response (names and grouping depend on the caption content):

```json
{
  "Library Panic": [
    "00000000-0000-4000-8000-000000000001",
    "00000000-0000-4000-8000-000000000003"
  ],
  "Dining Hall Regret": [
    "00000000-0000-4000-8000-000000000002",
    "00000000-0000-4000-8000-000000000004"
  ],
  "Other": ["00000000-0000-4000-8000-000000000005"]
}
```

The response is a JSON object whose keys are group names and whose values are
arrays of caption IDs. Every unique submitted ID appears exactly once.

- Accepts 1–500 entries. Repeated IDs are collapsed before fetching or embedding;
  surrounding whitespace is trimmed and UUIDs are normalized to lowercase.
- Uses the study endpoint's embedding model, cosine threshold, and clustering
  code. As in the study deduplication UI, HDBSCAN groups are selected when any
  exist; otherwise the cosine result is used.
- Uses the existing bucket-name generator. Names normally contain 2–4 words;
  missing or invalid generated names use its `Similar Captions` fallback.
  Repeated names receive suffixes such as `Library Panic (2)` so separate groups
  cannot overwrite one another.
- `Other` contains unmatched captions, including captions with empty content.
  These captions are **not** considered duplicates of one another. The key is
  omitted when every caption belongs to a similarity group.
- Caption IDs within each group follow their first appearance in the request.
- Database reads use batches of 100 IDs. Naming uses batches of up to 100 groups
  and samples up to 50 captions per group; all IDs remain in the response.

Invalid bodies or IDs return `400`. If any caption is missing or inaccessible,
the whole request returns `404` with `data.missingCaptionIds` before any AI calls.
Authentication and permission failures return `401` and `403`. Database and AI
errors propagate as error responses; no partial grouping is returned.
