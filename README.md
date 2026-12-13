# Nonchalant (local development copy)

A sanitized copy of the course's Nonchalant caption API that runs entirely on your machine, against
**your own** development Supabase project, so Funnybone can generate real captions with the
original humor flavors, prompt templates, models and multi-step pipeline. **It is not deployable.**
There is no AWS, SST, SQS, Lambda, S3 or CDN: an in-process worker and Supabase Storage replace them.

**Graders: start at [Grader setup](#grader-setup).** It takes you from an empty Supabase project to
captions from all four humor flavors.

## Local only vs. the Vercel deployments

| | Vercel (Funnybone, Chucklesome) | Local (this repository + local Funnybone) |
|---|---|---|
| Caption generation | **Not available.** Funnybone on Vercel has no `NEXT_PUBLIC_API_BASE_URL`, so it never asks for captions. It shows existing captions, votes, saves and feeds. | Available. Funnybone at `http://localhost:3000` with `NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:4020` calls this API. |
| AI provider keys, service role key | Never set there. | Only in this repository's `.env.local`. |
| `LOCAL_*`, `NONCHALANT_LOCAL_DEV`, `LOCAL_MODEL_OVERRIDES` | Not used. | Read by this API at startup. |
| Image uploads | Not available. | Into the private `nonchalant-local-images` bucket of your own Supabase project. |
| Network exposure | Public web. | Loopback only (`127.0.0.1`). The API refuses other hosts and origins, and it is not deployable. |

## Grader setup

Everything below runs on your machine against a Supabase project **you** create. Use your own
OpenAI and Gemini keys. No course key, course project or Vercel setting is needed. Generating
captions makes paid AI calls on your keys: up to 11 model calls per image across the four flavors
(fewer once an image's description and celebrity results are cached).

### What you need

- Node.js 24 and npm. PostgreSQL 17 client tools (`psql`) for the database restore.
- The course's **Supabase teaching-data ZIP** (`supabase-teaching-data-2026-10-19.zip`). It is not in
  this repository (see [What this repository does not contain](#what-this-repository-does-not-contain)).
- This repository (`nonchalant-local`) and the Funnybone repository, side by side.
- An OpenAI API key and a Gemini API key **that can use the models in [Model overrides](#model-overrides)**.

### 1. Supabase project and database

1. Create a new, empty Supabase project. Don't use one that holds other data.
2. Restore the teaching data by following `RESTORE.md` inside the ZIP:
   `sh restore.sh --dbname="host=… port=5432 user=… dbname=postgres sslmode=require" --password`.
   This restores the schema, functions and policies, plus the rows this API needs. That includes the
   four humor flavors in `humor_flavor_mix` (69, 99, 101, 102), their steps and prompts, and
   **`llm_models` rows 19 (`gemini-3.5-flash`) and 20 (`gpt-5.5-2026-04-23`)**, which the model
   overrides need. The tables and functions from `database/migrations/` that local caption generation
   uses are already part of that restore. Don't run those files. (029's matrix jobs are absent, and
   local mode disables those routes.)
3. In the Supabase SQL editor, review and then run these files from `proposed-migrations/`, in order.
   Run each preflight file first and compare its output. Each migration has a `_rollback.sql`.

   | Order | File | Needed for |
   |---|---|---|
   | 1 | `030_secure_caption_pipeline_access.sql` | **Required before any paid call.** Makes prompt logs, model rows and job tables unreadable or read-only for browser clients. |
   | 2 | `034_get_my_generation_metrics.sql` | Funnybone `/metrics` |
   | 3 | `035_get_my_generation_quality_metrics.sql` | Funnybone `/metrics` latency cards |
   | 4 | `036_posted_captions_feed.sql` | Funnybone Post/Newest feeds and **reading local images through Storage**. Its Storage policy names the bucket `nonchalant-local-images`, so keep that bucket name. |
   | 5 | `037_popular_captions_include_posts.sql` | Funnybone Past Week/Month/Year/All Time |
   | optional | `031_…`, `032_…` | Only for more than one API process (031), or caption RLS hardening (032). |
   | **do not run** | `033_add_gemini_3_8_flash_model.sql` | Only if you choose `gemini-3.8-flash` as the Gemini replacement instead. |

   You need no other permission changes, grants or row edits. The restore and these files set the
   database permissions.
4. Create your test user: **Authentication → Users → Add user**, with an email and password and
   "Auto Confirm User" checked. The restored Auth trigger creates its profile. Don't enable an
   imported placeholder account.

### 2. Configure this API

```sh
cd nonchalant-local
npm ci --ignore-scripts && npx nitro prepare
cp .env.example .env.local
```

Open `.env.local` in an editor and fill in your values. Don't paste keys into a terminal or chat.
`.env.local` is git-ignored: never commit it, and never put a key in `.env.example`.

- `LOCAL_SUPABASE_PROJECT_REF`, `SUPABASE_URL`: Project Settings → General (the project ref).
- `SUPABASE_ANON_KEY`: Project Settings → API Keys, the publishable (anon) key.
- `SUPABASE_SERVICE_ROLE_KEY`: the secret (service role) key. It stays in this backend only.
- `OPENAI_API_KEY` (platform.openai.com → API keys), `GOOGLE_AI_API_KEY` (aistudio.google.com →
  Get API key). Set a budget limit on both.
- Keep `LOCAL_MODEL_OVERRIDES` exactly as `.env.example` sets it, and leave
  `LOCAL_ALLOW_PAID_LLM_CALLS=false` for now.

Then:

```sh
npm run local:create-bucket   # creates the private bucket: images only, 20 MB per file
npm run local:check-config    # names which settings are present (never values), verifies both keys
                              # belong to your project, and confirms the bucket is private
```

Check that your provider keys can use the replacement models. These read-only listing calls are
free and make no generation calls. Each one should return HTTP 200 and the model, and OpenAI's
`shutdown_date` should be `null`:

```sh
set -a; . ./.env.local; set +a
curl -s -H "Authorization: Bearer $OPENAI_API_KEY" https://api.openai.com/v1/models/gpt-5.5-2026-04-23
curl -s -H "x-goog-api-key: $GOOGLE_AI_API_KEY" https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash
```

When both checks pass, set `LOCAL_ALLOW_PAID_LLM_CALLS=true` in `.env.local`.

### 3. Configure local Funnybone

In the Funnybone repository: `npm ci && cp .env.example .env.local`, then set:

```sh
NEXT_PUBLIC_SUPABASE_URL=https://<your project ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<your publishable key>      # never the service role key
NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:4020            # this API; leave empty on Vercel
LOCAL_IMAGES_STORAGE_BUCKET=nonchalant-local-images
ENABLE_NUDGE_PERSISTENCE=true                             # only after migration 030; saves nudges
```

### 4. Start (two terminals, in this order)

```sh
# Terminal 1: this API
cd nonchalant-local
npm run local:build && npm run local:start      # logs "Local Nonchalant ready on http://127.0.0.1:4020"
                                                # and "Caption worker running … Paid AI calls are ON."

# Terminal 2: Funnybone
cd funnybone
npm run dev                                     # http://localhost:3000
```

Every time you change `.env.local`, restart the API. The overrides and other settings are read only
at startup. A restart also clears the in-memory list of unavailable models.

### 5. Verify all four humor flavors

1. Open `http://localhost:3000`, then sign in at `/login-with-email` as your test user.
2. Upload an image and, optionally, add a nudge (context). Generate captions. One job runs every
   flavor in `humor_flavor_mix`, and each flavor runs its own multi-step chain:

   | Flavor | Slug | Steps → model that runs |
   |---|---|---|
   | 69 | `giga-chad` | 27, 28 → `gpt-4o-mini-2024-07-18`; 29 → `gpt-4.1-2025-04-14` |
   | 99 | `flavor-inside-my-head` | 154 → `gemini-3.5-flash` (override); 155, 156 → `gpt-5.5-2026-04-23` (override) |
   | 101 | `flavor-overreacting-a-bit` | 160, 161, 162 → `gpt-4.1-2025-04-14` |
   | 102 | `flavor-punny` | 163 → `gemini-3.5-flash` (override); 165 → `gpt-5.5-2026-04-23` (override) |

3. When the job finishes, open its job page (`/caption-job/<job id>`). To confirm per flavor, run this
   read-only query in the Supabase SQL editor, with your job id:

   ```sql
   SELECT t.humor_flavor_id, f.slug, t.status, t.attempts, t.error,
          cardinality(t.caption_ids) AS captions,
          (SELECT string_agg(s->'model'->>'provider_model_id', ', ')
             FROM jsonb_array_elements(t.steps) s) AS models_run
   FROM public.caption_generation_tasks t
   JOIN public.humor_flavors f ON f.id = t.humor_flavor_id
   WHERE t.job_id = '<job id>'
   ORDER BY t.humor_flavor_id;
   ```

   Expect four rows with `status = completed` and at least one caption each. For flavors 99 and 102,
   `models_run` lists the replacements, never `gemini-2.5-flash` or `gpt-5-2025-08-07`.
   `llm_model_responses.llm_model_id` records 19 and 20 for those steps.

### Temporary Gemini 503 ("This model is currently experiencing high demand")

A 503 is an overload, not a configuration error. Flavors 99 and 102 call Gemini in step 1, so only
they are affected. Flavors 69 and 101 finish normally. The worker retries the step: at most
`LOCAL_TRANSIENT_RETRY_ATTEMPTS` attempts in total (default 2, maximum 5). It respects the provider's
Retry-After, but if the provider asks for more than a minute it does not retry. Then that flavor's
task is marked `failed` with `Generation step failed (upstream status 503)`, and the job finishes
with the other flavors' captions. Nothing retries forever. Generate again later.

If 503s persist, there are two ways to switch the Gemini replacement:

- **No database change:** set `gemini-2.5-flash=gemini-2.5-flash-lite`. That model already has
  `llm_models` row 15, but it is older and smaller.
- **Stable model, one migration:** run migration 033, then set `gemini-2.5-flash=gemini-3.8-flash`.

### Errors you may see

| Message | Meaning | Fix |
|---|---|---|
| `model gpt-5-2025-08-07 has been deprecated` (404) | `LOCAL_MODEL_OVERRIDES` is missing the OpenAI entry. | Copy the line from `.env.example` and restart. |
| `… was recently reported unavailable; not calling it again` | A model returned 404 in the last 15 minutes. Steps fail fast instead of calling it again. | Fix the override and restart; the restart clears the memory. |
| `Model override X -> Y has no llm_models row for that provider` | The replacement has no row in your database. | Restore the teaching data, or choose a replacement that has a row. |
| `503 paid_calls_disabled` | `LOCAL_ALLOW_PAID_LLM_CALLS` is not `true`. | Set it after completing the checks, then restart. |

### Tests (no network, no paid calls)

```sh
npm test                          # all Jest tests
npm run test:local                # the local adapter, worker and snapshot tests
npx jest src/local/model-overrides.spec.ts src/local/config.spec.ts \
  src/workers/caption-jobs.spec.ts src/utils/make-pipeline-step-request.context.spec.ts
npm run test:http                 # the real build against an in-process fake of Supabase
npm run test:caption-jobs:client
```

## What this repository does not contain

A grader can't reproduce the database from this repository alone. These items come from elsewhere:

- **The Supabase teaching data** (`supabase-teaching-data-2026-10-19.zip`, about 110 MB: schema,
  policies, humor flavors, prompts and `llm_models` rows). The course distributes it, and it holds
  anonymized but private course records, so it is deliberately not committed here. Without it, there
  are no flavors, prompts or model rows, and generation cannot run.
- **Your own Supabase project, test user, API keys and `.env.local` files.** These are per-grader
  and never committed.
- **Provider access.** OpenAI and Gemini decide which models a key can use. If a replacement model
  is not available to your key, choose another one that has an `llm_models` row (see Model
  overrides).
- The `npm run verify:*` and `test:caption-jobs:db` scripts expect the extracted teaching data at
  `../supabase-teaching-data` and a local PostgreSQL. They are optional for grading.

## What was removed from the course bundle

This folder was built from an allowlist of files. `nonchalant-staging/` and its ZIP are unchanged.

- `.env.staging` and `.env.production`, which held live course keys, plus `supabase/.temp` (the linked
  project), `sst.config.ts`, `sst-env.d.ts`, `sync-secrets-from-env.sh`, `.github/`, the original README
  (which contained database URLs with passwords), `create-jwt-for-testing.ts`, `test_scripts/` and every
  ops script under `scripts/` except the caption-job client and the database test runner.
- Deploy, secret-sync and course-project `supabase:types` scripts in `package.json`.
- Course Supabase project references in migration comments, now `<course-project-ref>`.
- There was no Git history to remove: the bundle has no `.git` folder. None was created.

A value-based scan checked every remaining file against all 43 credential, project and host values in
the bundle's environment files. None remain. Only the public course domain names are left, in code that
recognizes course image hosts. `src/local/course-denylist.ts` stores **SHA-256 digests only** of the
course keys, project refs and hosts, so the server can refuse them without containing them.

## Security model

- **Approved project only.** Startup requires `LOCAL_SUPABASE_PROJECT_REF`, and `SUPABASE_URL` must be
  exactly `https://<that ref>.supabase.co`. Course projects are refused by digest. Legacy JWT keys
  must carry that ref and the right role. At startup the anon key and service role key are both checked
  against the approved project, and the image bucket must exist and be private.
- **Course credentials refused.** Any Supabase, OpenAI, Gemini or xAI key matching a course key's digest
  stops startup. So does setting `CAPTION_JOBS_QUEUE_URL`, `BASE_DOMAIN`, AWS, SST, Slack, Sidechat or
  Student Brain variables.
- **Service role key stays in this backend.** Funnybone never receives it, and it never leaves the
  server process.
- **Loopback only.** `HOST` must be `127.0.0.1`. Requests must carry a loopback `Host` header, which blocks
  DNS rebinding. Browser requests are accepted only from `LOCAL_ALLOWED_ORIGINS`. Only the six routes
  Funnybone uses are reachable; study, matrix, machine-token, Slack and admin routes return 404.
  Requests are refused until the startup checks pass.
- **No paid calls by accident.** With `LOCAL_ALLOW_PAID_LLM_CALLS` unset, uploads work, but caption
  generation returns `503 paid_calls_disabled` and the worker does not start.
- **Uploads.** Each upload goes to a one-time signed target under `uploads/<your user id>/`. Only that
  user can ingest it. The bytes must decode as JPEG, PNG, WebP, GIF or HEIC, whatever type was declared.
  EXIF and GPS metadata are stripped. Files are capped at 20 MB.
- **Link uploads (SSRF protection).** Off by default. Hosts listed in `LOCAL_ALLOWED_IMAGE_URL_HOSTS`
  are fetched over HTTPS on port 443 only. Every resolved address must be public, and the connection is
  pinned to the checked address. Redirects are refused, and size and time are bounded. Course hosts can
  never be allowlisted.
- **Logs.** Worker logs record error codes, never prompts, keys or row data.

## Storage

The bucket is private. `images.url` holds a stable reference,
`http://127.0.0.1:4020/local-images/content/<sha256>`, never a signed URL. Each request for it is
redirected to a fresh signed URL that lasts `LOCAL_SIGNED_URL_TTL_SECONDS`, so saved images never
expire. Model steps download the bytes with the service role and send them to the provider, so no URL
is shared with OpenAI or Gemini. Images whose URL is not local storage, such as course CDN images in the
restored data, are refused rather than fetched.

Identical uploads share one stored object, named by content hash. Each user still gets their own
`images` row. As in the original, uploading the same photo again reuses your existing image row,
including its saved context and cached analysis; set `LOCAL_IMAGE_DEDUP=off` to always create a new
row. Thumbnails are not generated. References have no file extension, so Funnybone's grid shows the
original. The original image-hash database functions only accept the course image hosts, so local
duplicate detection queries your own rows with your JWT instead.

## Worker

`src/local/caption-worker.ts` replaces SQS and the Lambda consumers. The database remains the source
of truth, using the original functions unchanged:
- `dispatch_caption_generation_tasks` reserves work.
- `claim_caption_generation_task` takes a 13-minute lease.
- `checkpoint_caption_generation_task` commits each step and the final captions exactly once.
- `fail_caption_generation_task` retries with backoff, up to five attempts.

Tasks run through the original `processCaptionTask`, but only for jobs this local API created (they carry `contextSnapshots`) and only when the image is in local storage, checked before claiming. Historical jobs imported with the restored data are never reserved, claimed or retried (`src/local/local-jobs.ts`). A recovery pass every 15 seconds replaces the
scheduled dispatcher, picking up backoff retries, expired leases and lost wake-ups. Concurrency is
`LOCAL_WORKER_CONCURRENCY`. Idempotency keys work as before.

Locally, retries are shorter than in the hosted design (`src/local/retry-policy.ts`), with no SQL
change. Each model call gets `LOCAL_MODEL_TIMEOUT_SECONDS` (90 by default, instead of 10 minutes).
A step that hits a rate limit, an overload or a timeout is tried at most
`LOCAL_TRANSIENT_RETRY_ATTEMPTS` times (2 by default) and then fails, so the other flavors' captions
are not held up for minutes. A provider's Retry-After is respected: the worker keeps the lease and
waits out any time beyond the database backoff before recording the failure. A provider asking for
more than a minute is not retried. Permanent failures are never retried. Hosted mode is unchanged.

The step that writes the captions also receives the job's context snapshot as creative direction,
unless its prompt already includes `${imageAdditionalContext}` (`src/utils/creative-direction.ts`).
Jobs without a context, and older jobs without a snapshot, send exactly the same prompts as before.

## Context snapshots and contextual regeneration

The investigation found that an immutable per-generation snapshot is required. It is implemented
without a schema change.

- **Mid-generation changes to `images.additional_context`.** The original read the row at every step,
  so an edit reached a running job's later steps. Now `submitCaptionJob` copies the saved context into
  the job's existing `request` JSON (`contextSnapshots`), and every step uses that copy. A request may
  also send `additionalContext`, which must equal the saved value (`409 context_mismatch`). That
  enforces save first, then submit.
- **Previous or pending jobs for the same image.** A second job for the same owner and image is refused
  with `409 generation_in_progress` while one is queued or running. The check and the insert happen
  under a per-image lock, re-checking the idempotency key so a simultaneous retry gets the same job.
  This is atomic for this single process. Migration 031 makes it atomic in the database.
- **Idempotency.** A retry with the same key returns the original job, which keeps the context it
  started with. Reusing a key with different inputs is `409 idempotency_conflict`.
- **Duplicate images.** A re-upload reuses the row (see Storage). Its new nudge becomes the saved context
  for the next job, and earlier jobs keep their own snapshots. If an earlier job on that image is still
  running, the new generation is refused with `generation_in_progress` until it finishes.
- **Cached celebrity recognition.** `celebrity_recognition` and `image_description` are cached on the
  image and shared by every flavor. In the default mix, flavor 101's celebrity step includes
  `${imageAdditionalContext}` but flavor 69's does not, so a context-shaped result could be cached and
  reused by later jobs and other flavors. Steps whose prompt includes the context now neither read nor
  write these caches. Context-free steps keep using them. Caches already written in the restored data
  cannot be told apart and are left as they are.
- **Attribution.** Each caption links to its task (`caption_generation_tasks.caption_ids`), the task to
  its job, and the job's `request.contextSnapshots` records the exact context used. The status API
  returns it to the job's owner. The rendered prompts in `llm_model_responses` also contain it.

## Database changes (proposed, not applied)

All in `proposed-migrations/`. Each has an exact rollback, and none changes any rows.

| File | Status | What it does |
|---|---|---|
| `030_secure_caption_pipeline_access.sql` | **Required before paid calls** | Makes prompt logs and per-request pipeline rows service-role only. Makes prompt templates, models and prompt inputs read-only for clients. Makes job and image-hash tables and functions service-role only. Revokes the dedup view. Funnybone does not use any of these. |
| `031_one_active_caption_job_per_image.sql` | Optional | Option 3b: an advisory-lock guard in `submit_caption_generation_job`, needed only for more than one API process. |
| `032_enable_captions_rls.sql` | Optional | Captions: RLS on with the existing policies plus visitor read access to public captions on shared images. Owners may only post, unpost or delete; clients cannot insert captions or change `like_count`. Votes: own rows only, +1/-1, one per user per caption, only on visible captions, with the like counter fixed for RLS. Saves: own rows only. Reports: the existing policies take effect. Pins the search path of three helper functions. |
| `034_get_my_generation_metrics.sql` | Optional (Funnybone `/metrics`) | One read-only `SECURITY DEFINER` function returning the signed-in user's own counts, percentages and seven UTC daily counts. No tables. Preflight, rollback and verification files alongside. |
| `035_get_my_generation_quality_metrics.sql` | Optional (Funnybone `/metrics` latency cards) | One read-only `SECURITY DEFINER` function returning the signed-in user's median and P90 end-to-end generation latency and the number of jobs behind them, over 034's population. No tables; 034 untouched. Test: `npm run verify:035`. |
| `036_posted_captions_feed.sql` | Required for Funnybone's Post, Newest and public images | Adds `captions.posted_at` (set only by `set_caption_posted()`, no backfill), a policy making deliberately posted captions visible to everyone (so others can vote and save), feed functions returning only feed fields, and a `storage.objects` read policy on the private local-images bucket limited to owners, shared images and posted captions. Image rows stay private. Optional selective backfill file alongside. Test: `npm run verify:036`. |
| `037_popular_captions_include_posts.sql` | Requires 036 (Funnybone's Past Week/Month/Year/All Time) | One read-only function, `get_popular_captions(period, limit)`: posted captions (any likes, windowed by `posted_at`) plus the historical liked captions on public images, ranked by likes, then time, then id. Feed fields only; never imported public captions on private images. No tables, policies or grants on image rows. Test: `npm run verify:037`. |
| `*_rollback.sql` | | Restore the exact prior state. Roll back in reverse order: 032, 031, 030. |
| `preflight_readonly.sql` (before 030), `preflight_032_readonly.sql` (before 032), `verify_after_readonly.sql`, `snapshot_access_state.sql` | Read-only | Check the live schema before, verify after, and record access state for backup. |

Verified on a throwaway, schema-only Postgres built from the restored dump. It uses a private Unix
socket, has no TCP and contacts nothing remote:

```sh
npm run verify:rls         # 68 checks across before, after 030 and after 032
npm run verify:rollback    # exact change list per migration; each rollback restores the prior state
npm run verify:active-job  # 9 checks, including 8 truly simultaneous submissions
npm run verify:sql-files   # the read-only preflight and verification files report correctly
```

## Configure, run and test

See [Grader setup](#grader-setup): it covers configuration, migrations, startup and tests.
In short:

```sh
cp .env.example .env.local                     # then fill in your own values in an editor
npm ci --ignore-scripts && npx nitro prepare   # once
npm run local:create-bucket && npm run local:check-config
npm run local:build && npm run local:start     # http://127.0.0.1:4020
npm test                                       # all Jest tests, no network
```

## Image retrieval

`GET /local-images/content/<sha256>` returns the image bytes only if the caller may read the
`images` row with that exact URL under RLS. With a user's bearer token, that means their own images
plus public and shared ones; with no token, only public and shared images. Missing and forbidden
images both return 404, and a forged token returns 401. No signed Storage URL ever reaches the
browser. Temporary `uploads/` keys are never served: they are deleted once the image is stored.

An `<img>` cannot send a bearer token, so Funnybone renders local references through its own
same-origin proxy, `/api/local-images/...`. The proxy verifies the user with Supabase Auth, checks
the row under RLS, and forwards that user's token. `npm run test:http` exercises the real build
end to end against an in-process fake of Supabase.

## Model overrides

The saved humor-flavor steps name provider models in `llm_models`. Some of those models have been
retired by their providers since the data was captured. `LOCAL_MODEL_OVERRIDES` swaps a model at run
time without editing prompts, flavors, steps or database rows. The four configured flavors need:

```sh
LOCAL_MODEL_OVERRIDES=gemini-2.5-flash=gemini-3.5-flash,gpt-5-2025-08-07=gpt-5.5-2026-04-23
```

| Configured model | Why it is replaced | Replacement | `llm_models` row | Used by |
|---|---|---|---|---|
| `gemini-2.5-flash` (row 14) | Google returns 404 ("no longer available"); shutdown Dec 1, 2026 | `gemini-3.5-flash` | 19 | flavor 99 step 154, flavor 102 step 163 |
| `gpt-5-2025-08-07` (row 16) | OpenAI returns 404 ("has been deprecated"); shutdown Dec 11, 2026 | `gpt-5.5-2026-04-23` | 20 | flavor 99 steps 155, 156; flavor 102 step 165 |

**A replacement must meet both conditions:**

1. **It exists in `llm_models` for the same provider.** Job snapshots and
   `llm_model_responses.llm_model_id` record the model that actually ran, so a replacement with no row
   fails closed, as a permanent error, before any call: `Model override X -> Y has no llm_models row
   for that provider`. A row with the same id under another provider is never used. Rows 19 and 20
   come with the restored teaching data. Any other replacement needs its own row: for
   `gemini-3.8-flash`, that row comes from `proposed-migrations/033`.
2. **Your API keys can use it.** Providers decide which models each account can use. Check with the
   free model-listing calls in [Grader setup](#2-configure-this-api) before enabling paid calls.

Format: comma-separated `from=to` pairs of lowercase provider model ids. Spaces are ignored.
Duplicates, `from=from`, and chains (`a=b,b=c`) are refused at startup.

The rules:

- **Where it applies.** When a job is created, the override is written into its snapshot. It is
  applied again at each step.
- **Models with no override run unchanged.** Flavors 69 and 101 use `gpt-4o-mini-2024-07-18` and
  `gpt-4.1-2025-04-14`, which OpenAI lists for shutdown on Jan 14, 2027.
- **Overridden steps skip the shared image caches,** so a cached result from the configured model is
  never reused.
- **Prompts and nudges are unchanged.** The step's prompts, schema, temperature, image input and
  context (nudge) handling stay as they were.
- **Both `gpt-5.x` models take the same SDK path.** `@ai-sdk/openai` treats every `gpt-5*` id as a
  reasoning model with strict structured output.
- **A 404 is remembered for 15 minutes.** After a provider reports a model as not found, it is not
  called again for that long. Later steps fail at once with `… was recently reported unavailable`.
  A 503 is not remembered: it is retried within `LOCAL_TRANSIENT_RETRY_ATTEMPTS`.
- **Permanent errors are never retried.** That covers 4xx errors other than 408, 409 and 429, plus
  anything the provider marks non-retryable.
- **Local logs record only a summary of each error,** never the prompt or the image.

Tests: `src/local/model-overrides.spec.ts`, the override cases in `src/local/config.spec.ts` and
`src/utils/make-pipeline-step-request.context.spec.ts`, and the provider-error classification in
`src/workers/caption-jobs.spec.ts`.
