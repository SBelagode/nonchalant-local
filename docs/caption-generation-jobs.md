# Caption generation jobs

`POST /pipeline/generate-captions` now schedules durable work. This replaces its
previous synchronous behavior: callers must handle `202` and poll for results.

## API contract

The existing request body remains supported:

```json
{
  "imageId": "00000000-0000-4000-8000-000000000001",
  "humorFlavorSlug": "dry-campus-roasts",
  "topics": ["Butler Library"]
}
```

Use either `imageId` or `studyImageSetId`. Optional `studyId` attaches the generated
captions to a study. User callers must own that study; machine callers retain their
existing privileged study access. Omitting `humorFlavorSlug` captures the current
flavor mix, including its caption counts. A job is limited to 100 image/flavor
combinations. Input access and prompt configuration are checked before acceptance.

The response is HTTP **202 Accepted**, with `Cache-Control: no-store` and a
`Location` header equal to `statusUrl`:

```json
{
  "jobId": "00000000-0000-4000-8000-000000000002",
  "statusUrl": "/pipeline/caption-job/00000000-0000-4000-8000-000000000002"
}
```

Send an `Idempotency-Key` header (1–200 characters) for each logical request. Retry
an uncertain submission with the **same key and body**. Keys are scoped to the
authenticated user or machine client. Changing the normalized body with the same
key returns `409`; using a new key intentionally creates another generation.
Without a key, every submission creates a new job. A repeat preserves the original
image set, flavor configuration, and job results even if those sources change.

Poll `GET /pipeline/caption-job/<id>`, initially every three seconds.
Authenticate as the submitting user/client. Machine callers need `captions:write`
on both routes. A different caller receives `404`. No bearer tokens are stored in
jobs or queue messages.

The status response includes the original request fields, `jobId`, `statusUrl`,
`createdAt`, resolved `imageIds`, `captionIds`, `errors`, and:

```json
{
  "status": "running",
  "progress": {
    "total": 2,
    "completed": 1,
    "failed": 0,
    "completedSteps": 5,
    "totalSteps": 8
  }
}
```

`tasks` contains progress per image/flavor: `taskId`, `imageId`, `humorFlavorId`,
`status`, `completedSteps`, `totalSteps`, `attempts` for the current step,
`captionIds`, `error`, and `updatedAt`. Prompt text and intermediate outputs are
excluded. Results from finished tasks are available while others run.

| Status | Meaning |
| --- | --- |
| `queued` | No task has started |
| `running` | Work has started; includes waits between steps and retry backoff |
| `completed` | All tasks succeeded |
| `partially_completed` | All tasks finished, with both successes and failures |
| `failed` | All tasks failed |

The last three statuses are terminal. The status endpoint returns HTTP `200` for a
found job even when generation failed; inspect `status` and `errors`. Refreshing
the caller's credentials must continue polling the existing job.

## Execution and recovery

Submission atomically creates a job, caption requests, prompt chains, and tasks in
Postgres. Each task holds a snapshot of the ordered prompts, temperature, model,
provider, input/output types, and caption count. Dynamic retrieval context and
image metadata are resolved when a step runs.

SQS carries only task IDs. Workers claim a database lease, execute **one step**,
and checkpoint the output before dispatching another invocation. Earlier step
outputs are restored from the checkpoint. The final checkpoint inserts captions,
optional study mappings, and completion state in one transaction.

The API and workers attempt immediate dispatch. A scheduled dispatcher runs every
minute, recovering unsent tasks after a two-minute dispatch reservation expires.
The database remains the source of pending work if queue delivery fails.

Workers allow five concurrent invocations. Each has a 12-minute Lambda timeout and
a 13-minute database lease, so a replacement cannot overlap a still-live invocation
after a hard timeout. The main model call has a 10-minute abort deadline, including
time already spent preparing that step. Supporting retrieval/embedding operations
remain bounded by the worker's hard timeout. Chains can span many invocations.

Transient failures retry with bounded exponential backoff, up to five attempts per
step. A successful checkpoint resets the attempt counter for the next step.
Permanent provider errors fail the task. SQS infrastructure failures use partial
batch responses and a dead-letter queue; database recovery also covers a worker
that crashes before recording an error.

Duplicate deliveries cannot duplicate published captions. A crash after an external
model returns but before its checkpoint commits can still repeat that model call
and its cost. Saved model-response logs are diagnostic records, not checkpoints.

## Rollout

1. Apply `database/migrations/011_create_caption_generation_jobs.sql` to the target
   Supabase environment after the preceding migrations.
   Verify machine audit columns and nullable user/profile attribution fields first.
   Environments already using `auth_clients` that missed the older machine audit
   changes need `012_backfill_machine_attribution.sql` before migration 011.
   Apply the API logging migration 010 if its tables are also missing.
2. Regenerate `src/types/supabase.ts` with the repository's type-generation command
   against the intended environment. Job and task types in
   `src/types/caption-jobs.ts` use that generated schema.
3. Deploy the SST stack: it creates the queues, worker, and scheduled dispatcher,
   supplies `CAPTION_JOBS_QUEUE_URL`, and updates the API.
4. Update external callers to handle `202` and polling as part of the same rollout.
   This endpoint has no synchronous compatibility mode. The bundled DB-image batch
   script already polls, refreshes credentials, and reports terminal failures.
5. In staging, submit a real image/flavor job, observe each step, and verify the
   final caption IDs and study mappings before production rollout.

The API and worker require `SUPABASE_SERVICE_ROLE_KEY`. The worker also receives
the same provider and Student Brain credentials as the API. Job tables and RPCs
are service-role-only; the API performs input authorization and ownership checks.

The Twitter convenience route currently uses its own synchronous helper; this
change replaces the `/pipeline/generate-captions` endpoint specifically.

## Local checks

```bash
npm test -- --runInBand
npm run test:caption-jobs:client
npm run test:caption-jobs:db
npm run build
```

The database test creates a disposable Postgres cluster with a minimal existing
schema fixture, applies the actual migration, and tests submission atomicity,
owner isolation, duplicate delivery, lease expiry, retry limits, and transactional
caption publication. It never connects to staging or production. By default it
uses Homebrew PostgreSQL 17; set `CAPTION_TEST_PG_BIN` to another installation's
binary directory if needed.

`npm run dev` serves the API but does not start SQS or the scheduled worker. Full
generation requires the deployed worker and queue or an explicitly configured
local equivalent. Accepted database work stays queued until a dispatcher runs.
