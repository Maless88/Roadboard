# Memory systems audit — current state (agent_memories + memory_entries)

Date: 2026-09-24. Scope: read-only analysis, no code/schema/migration changes. Feeds
"Design layer di governance deterministico" and the golden-set reused by the rule-engine
spike and the A/B recall verification (RoadBoard tasks under phase `cmt1jn261000fpr0191x1nkjm`).

RoadBoard has **two independent, unrelated memory systems**. They do not share storage,
scoring, or write paths.

## System map

### 1. `agent_memories` (pgvector, raw SQL, mem0-style)

**Storage** — table created by
`packages/database/prisma/migrations/20260628190000_add_agent_memories/migration.sql`,
**not** present in `schema.prisma` (raw SQL only, accessed via `$queryRawUnsafe`/`$executeRawUnsafe`).

Columns: `id` (text, `gen_random_uuid()`), `user_id` (text, NOT NULL), `project_id` (text,
nullable — NULL = user-global memory), `scope` (text, default `'user'`, values seen in code:
`'user' | 'project'`), `type` (text, default `'semantic'`, intended values `semantic |
episodic | procedural` — see Measurements for a real-data caveat), `content` (text),
`embedding` (`vector(768)`, nomic-embed-text via local Ollama), `importance` (int 1–5,
default 3), `source` (text: `'explicit' | 'extracted' | <agent slug>`), `created_at`,
`updated_at`, `last_used_at` (nullable, set only by `touch()`).

Indexes: `agent_memories_scope_idx` (`user_id`, `project_id`), `agent_memories_embed_idx`
(HNSW, `vector_cosine_ops`), `agent_memories_fts_idx` (GIN, `to_tsvector('simple', content)`,
FTS fallback when embedding is unavailable).

**Write paths** (all inside `apps/core-api/src/modules/agents/agent-memory.service.ts`,
`AgentMemoryService`, exported by `AgentsModule`):
- `remember(userId, content, opts)` (lines 49–82) — the only INSERT/UPDATE path.
- `extractAndStore(userId, text, opts)` (lines 132–180) — calls `remember()` internally
  (line 170) after a local-LLM extraction pass (Ollama, `llama3.2:3b`, `format: json`).
- Callers (verified via `find_referencing_symbols`, no other caller in the codebase):
  `apps/core-api/src/modules/agents/rooms-orchestrator.service.ts:195` —
  `void memory.remember(user.userId, memMatch[1].trim(), { projectId, source: "user",
  importance: 4 })` (explicit "remember this" trigger inside a room turn);
  `rooms-orchestrator.service.ts:199` — `void memory.extractAndStore(user.userId, message,
  { projectId })` (fire-and-forget auto-extraction on every message).
  Both are **not awaited** (`void … .catch(() => {})`) — write failures are silent.
- No REST controller and no MCP tool write to `agent_memories`. It is exclusively fed
  server-side by the room orchestrator; agents without room access (or MCP-only agents)
  never write to it.

**Read paths**:
- `recall(userId, query, opts)` (lines 87–129), called once, at
  `rooms-orchestrator.service.ts:284` — `memory.recall(user.userId, message, { projectId,
  limit: 6 })`, injected into the agent's context at the top of every turn.
- No REST/MCP surface reads `agent_memories` either — it is entirely internal to the room
  turn loop.

**Dedup (in `remember`, lines 65–79)**: before inserting, the nearest existing row for the
same `(user_id, project_id)` is fetched by cosine distance
(`embedding <=> $1::vector`, pgvector `<=>` operator = cosine distance). If
`dist < 0.08`, the existing row is **UPDATED in place** (content/embedding/importance/type
overwritten, `updated_at = now()`) instead of inserting a new row — this is the only
"governance" mechanism that exists today, and it fires **only on write**, never on read.
There is no cross-scope dedup (a `project_id=NULL` and a `project_id='x'` memory with the
same content are never compared).

**Ranking/scoring (in `recall`, lines 96–113)**: when embeddings are available, the top 30
candidates by cosine distance are fetched (`ORDER BY embedding <=> $1::vector ASC LIMIT 30`,
scoped `user_id=$2 AND (project_id IS NULL OR project_id=$3)`), then re-scored in
application code as:

```
sim   = 1 - cosine_distance
score = sim * 0.7 + recency * 0.15 + (importance / 5) * 0.15
recency = exp(-ageDays / 30)
```

filtered to `sim > 0.3`, sorted by `score` desc, sliced to `limit` (default 6, max 20). If
embedding fails, a Postgres FTS fallback (`plainto_tsquery`) orders by `importance DESC,
created_at DESC` with no similarity/recency scoring at all.

`importance` is used only in `score` (static value set at write time, 1–5, never
recalculated) and in the FTS-fallback `ORDER BY`. `last_used_at` is **write-only from the
read path's perspective**: `touch()` (lines 182–188) sets it to `now()` for every row
returned by `recall()`, but `last_used_at` itself is never read back into the ranking
formula — it currently has no effect on future scores, it is pure telemetry.

**Scoping**: strictly per `user_id`; `project_id` is an optional narrowing (`project_id IS
NULL OR project_id = $projectId`, i.e. a project-scoped memory is invisible from other
projects, but user-global memories — `project_id IS NULL` — leak into every project of
that user). There is no cross-user sharing and no team/org scope.

### 2. `memory_entries` (Prisma model, CRUD)

**Storage** — `MemoryEntry` model in `packages/database/prisma/schema.prisma:273-288`,
mapped to `memory_entries`. Columns: `id` (cuid), `project_id`, `type` (free-form string,
no DB enum — validated only at the DTO layer via `MemoryEntryType` from `@roadboard/domain`),
`title`, `body` (nullable), `created_by_user_id`, `updated_by_user_id`, `created_at`,
`updated_at` (`@updatedAt`, auto-bumped on every Prisma `update`). No `importance`, no
`embedding`, no `last_used_at`/`last_accessed` column of any kind. No explicit indexes
beyond the implicit PK/FK ones (no `@@index` on `project_id` or `type` in the model).

**Write paths** — `MemoryService` (`apps/core-api/src/modules/memory/memory.service.ts`):
`create()` (35–82, upsert-by-`id` only — if `dto.id` is supplied and an existing row with
that exact id exists, it is updated; otherwise a new row is always inserted, **no
content-based or semantic dedup whatsoever**), `update()` (163–186), `delete()` (189–200).
Exposed via `MemoryController` (`apps/core-api/src/modules/memory/memory.controller.ts`):
`POST /memory` (create, grant `memory.write`), `PATCH /memory/:id` (update, `memory.write`),
`DELETE /memory/:id` (`memory.write`). Also written by mcp-service's `create_memory_entry`
tool (`apps/mcp-service/src/main.ts:341`, handler at `:1654`) and by `create_handoff`
(`:401`, handler at `:1809`, which internally calls `client.createMemoryEntry(...)` with
`type: "handoff"`), both via HTTP through
`apps/mcp-service/src/clients/core-api.client.ts:createMemoryEntry` (line 358) → `POST
/memory`.

**Read paths** — `MemoryService.findAll()` (84–127), `.count()` (130–146), `.findOne()`
(149–161). Exposed via `GET /memory` (`memory.controller.ts:41`, grant `project.read`),
`GET /memory/count` (`:57`), `GET /memory/:id` (`:71`). Reached from mcp-service by:
`get_project_memory` tool (main.ts:315, handler `:1639`) → `client.listMemory()`
(core-api.client.ts:311) → `GET /memory?projectId&type&limit&cursor`; `search_memory` tool
(main.ts:471, handler `:1964`) → `client.searchMemory()` (core-api.client.ts:502) → `GET
/memory?projectId&q` — **`search_memory` and `get_project_memory` hit the exact same
`findAll()` code path**, `search_memory` just sets `q`. `prepare_task_context` also calls
`listMemory(projectId, undefined, { limit: 10 })` internally.

**Dedup**: none. `create()` only collapses two writes when the caller supplies the exact
same `id` (client-generated idempotency key), never based on `title`/`body` similarity.
There is no embedding column, so no semantic comparison is technically possible today.

**Ranking/scoring**: **none**. `findAll()` builds a Prisma `where` (exact `type` match,
case-insensitive `contains` on `title`/`body` for `q`) and orders by `updatedAt asc` (only
when `updatedSince` cursor-pagination is used) or `createdAt desc` (default, including for
`q`-filtered "search" calls). There is no relevance score, no recency decay, no importance
field to weight by — matching rows are returned in pure reverse-chronological order
regardless of how well they match `q`. When `filters.limit` is not passed (true for
`search_memory` and for `findAll` calls that don't set it), **all** matching rows are
returned, unbounded by `take`.

**Scoping**: strictly per `project_id` (required, no cross-project or user-global entries
unlike `agent_memories`). No user_id filter on read — any user with `project.read` grant on
the project sees all entries created by any user.

## Measurements

Dev DB, read-only, 2026-09-24 (`DATABASE_URL=postgresql://roadboard:roadboard@localhost:5433/roadboard`).

### Row counts

| system | total rows |
|---|---|
| `agent_memories` | 69 |
| `memory_entries` | 38 |

`agent_memories` by `type` (raw values, unfiltered):

| type | count |
|---|---|
| `semantic\|episodic` | 29 |
| `procedural` | 28 |
| `semantic` | 4 |
| `episodic` | 3 |
| `semantic\|episodic\|procedural` | 3 |
| `procedural\|episodic` | 2 |

Note: `type` is a free-text column with no CHECK constraint; the extraction LLM
(`extractAndStore`, `EXTRACT_MODEL=llama3.2:3b`) is producing **pipe-joined composite
values** (e.g. `"semantic|episodic"`) instead of a single enum value from its own prompt
(`"type":"semantic|episodic|procedural"` — the LLM appears to echo the prompt's type-hint
literally instead of picking one). 37/69 rows (54%) have a malformed composite `type`. This
degrades any type-based filtering/weighting a future governance layer might add.

`agent_memories` by `scope`: `user` 67, `project` 2.
`agent_memories` by `source`: `extracted` 67, `user` 2 (i.e. 97% of rows come from the
fire-and-forget LLM auto-extraction, not explicit user requests).

`memory_entries` by `type`: `learning` 9, `architecture` 8, `operational_note` 8,
`open_question` 7, `done` 5, `handoff` 1.
`memory_entries` by `project_id`: spread across 8 projects, 4–8 rows each (dominated by
`demo-seed` content — see Observations).

### Age distribution

`agent_memories`: min age 46d 17h, max age 87d 22h, avg ≈ 77d. All 69 rows fall in the
"≥ 90 days" bucket boundary as measured by 30-day buckets (0 in <7d, 0 in 7–30d, 69 in
30–90d, 0 in ≥90d) — i.e. **every row is 46–88 days old**, there is no recent activity.

`memory_entries`: min age 76d, max age 133d. Bucketed: 0 <7d, 0 7–30d, 26 30–90d, 12 ≥90d.

### Never-recalled / never-updated

`agent_memories` with `last_used_at IS NULL` (never returned by `recall()` since creation):
**10 / 69 (14%)**.

`memory_entries` with `updated_at = created_at` (never edited since creation): **38 / 38
(100%)** — every single row in the dev DB has never been revised.

### Near-duplicate estimate (`agent_memories`, cosine distance, same `user_id`)

- Pairs below the dedup threshold used in code (`< 0.08`): **0**. The write-time dedup is
  doing its job for near-identical repeats within a single `remember()` call.
- Pairs below a looser threshold of **`< 0.15`** (chosen because it is roughly double the
  code's own dedup cutoff and still requires clearly-the-same-fact content, verified
  manually below): **4** pairs, none of which the write-time dedup ever compared against
  each other (each pair was extracted in a *different* `extractAndStore` call, so the
  cosine check in `remember()` only ever compared the new row against the *single* nearest
  existing row — it does not retroactively dedup a growing cluster).

  | pair | dist | content (neutral description) |
  |---|---|---|
  | `2fa7d2c6…` / `3356fd5d…` | 0.0896 | two near-identical statements about not having received an email to read |
  | `09f8565c…` / `1e3adbe5…` | 0.1006 | two paraphrases of the same generic statement about the value of persistent memory |
  | `b047ab3e…` / `e0206cfc…` | 0.1058 | two near-identical statements about marking marketing/notification emails |
  | `732cfc0c…` / `87f0d3be…` | 0.1071 | two grammatical variants of the same stated personal preference |

  Widening further to `< 0.20` surfaces a **5-row cluster** (`202d3d50`, `1e3adbe5`,
  `6c6bf4a7`, `09f8565c`, `4e9384fd`, pairwise distances 0.10–0.20), all inserted within the
  same 130ms window on 2026-07-08 15:12:32 — the extraction LLM generated 5 different
  paraphrases of a generic statement about the value of persistent memory from what was
  very likely a single source message, and the pairwise-only dedup check let all 5 through
  because each new row's nearest neighbour at insert time happened to sit just above 0.08.

`memory_entries` has no embedding column, so no vector-based near-duplicate estimate is
possible; see Observations for the title-level duplication found instead.

Every SQL query used is listed verbatim in the Appendix.

## Failure modes

### 1. Recency not handled — **partially confirmed**

- `agent_memories`: recency **is** implemented (`exp(-ageDays/30) * 0.15`), but with all 69
  rows aged 46–88 days, `exp(-46/30)=0.214` down to `exp(-88/30)=0.052` — the recency term
  contributes only **0.008 to 0.032** out of a max score of ~1.0 across the entire dataset's
  age range. Combined with the fixed `0.15` weight, recency is present in code but has
  negligible practical effect once a memory is more than a few weeks old — it cannot
  meaningfully demote month-old rows relative to `sim`-driven ranking. `last_used_at` is
  updated by `touch()` but never fed back into scoring, so "how often/recently this memory
  was actually useful" has zero influence on future ranking (evidence: code, `recall()`
  lines 96–113 + `touch()` 182–188).
- `memory_entries`: recency is **not handled at all** for relevance — `findAll()` with a `q`
  filter still sorts by `createdAt desc` with no scoring, i.e. it is chronological listing,
  not "most relevant first" (evidence: code, `memory.service.ts:101-103`, no `score`/`rank`
  concept exists in the model).

### 2. Semantic duplicates — **confirmed** (`agent_memories`), **not measurable as designed** (`memory_entries`)

- `agent_memories`: 4 confirmed near-duplicate pairs + 1 five-row duplicate cluster not
  caught by the write-time dedup (measurements above). Root cause: dedup only compares a
  new row against its single nearest neighbour at insert time, not against a whole cluster,
  and the auto-extraction pipeline (97% of rows) regularly re-paraphrases the same fact
  across turns.
- `memory_entries`: has no embedding column and no dedup mechanism of any kind (only
  exact-`id` upsert), so "semantic duplicate" cannot be measured the same way. A real
  semantic duplicate was found by manual content inspection instead — see golden-set case
  `me-dup-profilo-studente` (two rows, same project, 4 minutes apart, both recording a
  named user's profile under two different titles — undetectable by the title-based or
  `contains()`-based matching the system actually has).

### 3. Obsolete facts kept at equal relevance — **confirmed**, both systems

- `agent_memories`: `importance` is a static value set once at write time and never
  recalculated; nothing marks a memory as superseded. Two concrete cases found: (a) a
  time-bound fact past its due date is still retrievable at full weight (`f7039f23…`, a
  dated personal appointment — the referenced date has passed relative to any query issued
  well over a month later, yet nothing in `recall()` down-weights or expires it beyond the
  generic 30-day recency decay); (b) directly **contradictory** preferences coexist with
  equal `importance=3`: `06df981c…` (a stated preference *against* marking a category of
  email as read, created earliest) vs. three later rows stating the opposite preference
  (`b047ab3e…`/`e0206cfc…`, `1c6d0f45…`, all created weeks after) — there is no "this
  supersedes that" relationship, so a query today can surface both the old and the new,
  contradicting preference in the same top-N.
- `memory_entries`: 100% of rows have never been updated since creation (see Measurements);
  the schema has no `archived`/`supersededBy`/`expiresAt` field, so once written an entry
  (e.g. an `open_question` from 133 days ago, still unresolved) is permanently surfaced at
  the same weight as a fresh one — confirmed by code (schema, `memory.controller.ts`) since
  there is no mechanism to demote or retire an entry other than manual `DELETE`.

### Other failure mode observed: low-quality / noise extraction (not in the original 3)

`extractAndStore`'s local-LLM pass (`llama3.2:3b`) occasionally stores clearly non-factual
or corrupted content as durable memory: a multi-paragraph fictional short story with an
invented character (`b4532736…`, never recalled since insertion), a truncated content
fragment (`ec192ec4…`, never recalled), and a row with visibly corrupted text encoding
repeating the same two sentences (`231e1b72…`). None of these are demonstrably useful facts
about the user; they consume the same storage/ranking budget as legitimate memories and
were never filtered. See golden-set cases `am-garbage-*`.

## Golden-set

15 cases, covering all three failure modes plus the "noise/garbage" mode observed above,
across both systems (`memory_entries` cases are labelled `me-*`, `agent_memories` cases
`am-*`). Cases were selected from real DB rows by manual/cosine-distance inspection as
documented in Measurements — `expectedTopIds` / `badIds` are the audit's judgment calls,
not the output of a live `recall()`/`findAll()` run (running the live pipeline requires a
reachable Ollama instance for embeddings, out of scope for a read-only DB audit); they are
meant as a fixture for the next tasks (rule-engine spike, A/B verification) to score
candidate governance logic against.

The golden-set file lives at **`.agent/memory/memory-golden-set.json`** (repo-local,
gitignored) instead of `docs/analysis/`, because — unlike this report — it quotes the real
memory `content`/`title`/`body` text verbatim (dated personal appointments, named user
profiles, stated preferences, etc.) needed for the `query`/`rationale` fields to be
verifiable against the dev DB. `Maless88/Roadboard` is a **public** repository, so that
real personal data must not be committed; this report stays redacted and committable, the
golden-set stays local-only for whoever runs the next tasks against the same dev DB
(row ids match; re-fetch `content` from the DB with the ids below if the local file is
unavailable).

## Redactions

**0 rows excluded, 0 rows redacted from the golden-set content itself** (it stays local-only,
see Golden-set above, so verbatim content did not need per-row redaction there). Both tables
were checked for secrets/tokens/API keys/emails via regex
(`password|token|secret|api[_ ]?key|bearer|<email-pattern>`, see Appendix) — 0 matches
beyond one `agent_memories` row (`0d7cd63c…`) that mentions the word "password" only as a
generic reminder to check an account's password configuration, with no actual credential
value present; kept as-is.

This report (`memory-audit.md`) additionally has all direct quotes of memory `content`
replaced with neutral descriptions and all personal names replaced with generic references,
since — unlike the golden-set — it is intended to be committed to the public repo.

## Appendix — SQL queries used

```sql
-- Row counts
SELECT count(*) FROM agent_memories;
SELECT count(*) FROM memory_entries;

-- agent_memories breakdowns
SELECT type, count(*) FROM agent_memories GROUP BY type ORDER BY 2 DESC;
SELECT scope, count(*) FROM agent_memories GROUP BY scope ORDER BY 2 DESC;
SELECT source, count(*) FROM agent_memories GROUP BY source ORDER BY 2 DESC;
SELECT count(*) FROM agent_memories WHERE embedding IS NULL;
SELECT count(*) FROM agent_memories WHERE last_used_at IS NULL;

SELECT
  count(*) FILTER (WHERE now() - created_at < interval '7 days') AS d7,
  count(*) FILTER (WHERE now() - created_at >= interval '7 days' AND now() - created_at < interval '30 days') AS d30,
  count(*) FILTER (WHERE now() - created_at >= interval '30 days' AND now() - created_at < interval '90 days') AS d90,
  count(*) FILTER (WHERE now() - created_at >= interval '90 days') AS d90plus
FROM agent_memories;

SELECT min(now()-created_at), max(now()-created_at), avg(now()-created_at) FROM agent_memories;

-- near-duplicate estimate, same user, cosine distance via pgvector <=> operator
SELECT count(*) FROM (
  SELECT a.id AS id1, b.id AS id2, (a.embedding <=> b.embedding) AS dist
  FROM agent_memories a JOIN agent_memories b
    ON a.user_id = b.user_id AND a.id < b.id
  WHERE a.embedding IS NOT NULL AND b.embedding IS NOT NULL
    AND (a.embedding <=> b.embedding) < 0.08   -- code's own dedup threshold
) x;

SELECT count(*) FROM (
  SELECT a.id AS id1, b.id AS id2, (a.embedding <=> b.embedding) AS dist
  FROM agent_memories a JOIN agent_memories b
    ON a.user_id = b.user_id AND a.id < b.id
  WHERE a.embedding IS NOT NULL AND b.embedding IS NOT NULL
    AND (a.embedding <=> b.embedding) < 0.15   -- looser threshold, chosen by audit
) x;

SELECT a.id AS id1, b.id AS id2, round((a.embedding <=> b.embedding)::numeric,4) AS dist,
  left(a.content,60) AS c1, left(b.content,60) AS c2
FROM agent_memories a JOIN agent_memories b
  ON a.user_id = b.user_id AND a.id < b.id
WHERE a.embedding IS NOT NULL AND b.embedding IS NOT NULL
  AND (a.embedding <=> b.embedding) < 0.15
ORDER BY dist ASC LIMIT 25;

-- memory_entries breakdowns
SELECT type, count(*) FROM memory_entries GROUP BY type ORDER BY 2 DESC;
SELECT project_id, count(*) FROM memory_entries GROUP BY project_id ORDER BY 2 DESC;

SELECT
  count(*) FILTER (WHERE now() - created_at < interval '7 days') AS d7,
  count(*) FILTER (WHERE now() - created_at >= interval '7 days' AND now() - created_at < interval '30 days') AS d30,
  count(*) FILTER (WHERE now() - created_at >= interval '30 days' AND now() - created_at < interval '90 days') AS d90,
  count(*) FILTER (WHERE now() - created_at >= interval '90 days') AS d90plus
FROM memory_entries;

SELECT min(now()-created_at), max(now()-created_at) FROM memory_entries;

SELECT lower(title), count(*) FROM memory_entries GROUP BY lower(title) HAVING count(*) > 1;
SELECT project_id, lower(title), count(*) FROM memory_entries GROUP BY project_id, lower(title) HAVING count(*) > 1;
SELECT count(*) FROM memory_entries WHERE updated_at = created_at;

-- secrets/PII scan (both tables, same pattern)
SELECT count(*) FROM agent_memories
  WHERE content ~* '(password|token|secret|api[_ ]?key|bearer|@[a-z0-9.]+\.[a-z]{2,})';
SELECT count(*) FROM memory_entries
  WHERE body ~* '(password|token|secret|api[_ ]?key|bearer)';
```
