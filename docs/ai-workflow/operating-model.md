# AI Workflow — Operating Model

Full protocol for the Analyst / Architect / Worker roles, the Cowork task queue,
and the output gate. `CLAUDE.md` carries only a compact summary; the Architect
and the Analyst MUST read this document in full before drafting a prompt,
writing a review verdict, promoting a task, or editing `PLAN.md`.

This document is the **single source of truth** for the workflow. If `CLAUDE.md`,
`AGENTS.md` or a skill disagrees with it, this document wins. Skills that refer to
`docs/AI-WORKFLOW.md` mean this document.

There are **two gates**: a prompt gate before a Worker is spawned (Analyst prompt
review) and an output gate before a result is promoted to `tasks/done/` (Analyst output
review, then Architect promote). High-risk work adds a read-only Codex check at both gates
(§Codex second check). Every task enters the workflow through the skill chain below.

## OPERATING MODEL

### Roles — Analyst / Architect / Worker (single-session subagent model)

Every Claude execution session is run by the **Architect**. Implementation is delegated to **Worker** subagents spawned from the Architect session via the Agent tool. The **Analyst** is a **review gate**: before any Worker prompt is spawned, it is reviewed and must reach an `approved` verdict. The Analyst is an independent Claude subagent with fresh context (Analyst role), at both gates. Codex adds a second, read-only check on high-risk work and is the Analyst only when the developer explicitly assigns it (§Codex second check). Serena state is shared across Claude instances — the Architect activates the project once and subagents inherit it automatically.

#### Default role

If the developer does not assign a role explicitly, assume **Architect** in a Claude session; Codex defaults to the second check (§Codex second check). When the Architect spawns a subagent via the Agent tool, the briefing must explicitly state its role: *"You are running in Worker role."* or *"You are running in Analyst role."* This ensures the subagent applies the right rules regardless of default.

#### Model check at session start

- Architect session → Opus (latest) is the expected model.
- Worker / Analyst subagents → Sonnet by default; Opus for complex prompts (heuristic below).

If the active Architect model is not Opus, emit a one-line warning to the developer. Warn once, then proceed.

##### Subagent model selection heuristic

Sonnet is the default. Bump to Opus (`model: "opus"` in the Agent call) when the prompt meets ANY of:

- Cross-domain refactor (schema + service + UI in one prompt).
- Migration combined with engine refactor.
- Prompt > ~250 lines AND touches ≥ 2 distinct domains.
- Re-try after a Sonnet attempt failed or produced an incomplete result.
- Architectural change with high blast radius (auth/RBAC, data-loss risk, schema drop, cross-account semantics).

Sonnet is sufficient for: targeted bug fixes (1–2 files), single-domain features, mechanical renames, cleanups.

When spawning a subagent, the Architect MUST state the chosen model in chat (`spawning Sonnet` / `spawning Opus`) together with the prompt summary, before calling the Agent tool.

#### Skill chain — every task (MANDATORY)

Every task goes through three skills, in this order, each **invoked explicitly** with the
Skill tool. Following a skill's steps from memory does not count. The skills live in
`.claude/skills/` (local, gitignored); Claude Code may list them with a folder prefix
such as `RB:deeper-planning`.

1. **`deeper-planning`** — before any prompt exists. Restate the task in one line, apply
   the four lenses (what an expert would add, the rawest source material, specific methods
   and tools, an external check that proves the result), and propose a plan whose steps each
   have a verifiable completion criterion. New work needs the developer's approval of the
   plan before step 2.
2. **`writing-plans`** — turns the approved plan into bounded Worker prompts in
   `tasks/todo/` (frontmatter, naming and anatomy below, model choice recorded) and runs the
   prompt gate with the Analyst.
3. **`subagent-driven-development`** — dispatches approved prompts (`todo/`→`run/`,
   RoadBoard `in_progress`, briefing with explicit role and model), then runs the output
   review and the promote step (§Output gate).

The chain applies to follow-ups too: a versioned prompt (`-v2`) or a prompt born from a
review finding re-enters at `writing-plans` (and at `deeper-planning` when it changes the
approach). The skills never override this document: both gates, the 3-round cap and the
role limits stay binding.

#### 1. Analyst — the review gate

Reviews Worker prompts before they are spawned (prompt gate) and Worker output before it is promoted (output review, §Output gate). Does NOT write code, does NOT write separate brief files, does NOT move lifecycle files, does NOT spawn subagents.

The Analyst reads the prompt file the Architect drafted in `tasks/todo/` and, verifying it against RoadBoard, `PLAN.md`, docs, and source code, returns a verdict by editing the prompt's frontmatter and appending one round to its `## Review log`:

- `approved` — the prompt is correct, complete, unambiguous, and safe to execute.
- `changes-requested` — lists precise, actionable improvement requests.

The Analyst defaults to `changes-requested` when the prompt is ambiguous, under-specified, unverifiable, or risky. Approval is earned, not assumed.

The Analyst's verdict is advisory input the Architect must act on, not repository truth: the Architect owns the final prompt and may push back in the review log if a request is wrong (but must resolve the disagreement before `approved`).

Analyst does NOT:

- Write or modify source code.
- Move files between `tasks/todo/`, `tasks/run/`, and `tasks/done/`.
- Update RoadBoard task status.
- Spawn Worker or Analyst subagents.
- Overwrite prior review rounds.

##### Codex second check (high-risk work)

The normal reviewer at both gates is the Claude Analyst. High-risk work also needs a
**read-only check by Codex at both gates**: on the prompt and on the result. In this document
"high-risk work" means anything that touches:

- access and permissions;
- data loss;
- schema or data migrations;
- production and deployment;
- parts shared between projects;
- architecture decisions with wide effects.

How it works:

- Codex reports to the Architect. It edits no files, changes no status and does not replace
  the Claude Analyst.
- The Architect records the findings in the review log of that gate, under
  `### Codex check — <blocking | no blocking findings | unavailable>`, and resolves the
  blocking ones before approval. This entry is not a review round.
- The Analyst does not write `approved` on high-risk work while the Codex entry for that gate
  is missing, has an unresolved blocking finding, or says `unavailable` without the
  developer's decision.
- If `approved` was already written when a blocking finding arrives, the Architect sets the
  gate back to `status: in-review` or `output_status: pending`, has the finding resolved (by
  the Worker at the output gate) and resubmits to the Analyst.
- **Low or medium risk**: Codex does not start on its own. The developer may ask for it.
- **Codex unavailable**: the Architect records it in the log and tells the developer. The
  high-risk approval stays on hold (`status: in-review` or `output_status: pending`) until the
  developer decides; the Architect records the decision in the same log. Never skip the check
  silently.
- **Codex as the only reviewer**: only when the developer explicitly assigns it. Codex then
  acts as the Analyst and follows the Analyst protocol; no separate Codex check is needed.

#### 2. Architect

Designs and plans. Does not directly modify source code — implementation happens via Worker subagents. Owns the prompt through the review loop.

Writes and maintains:

- `PLAN.md` — project milestone tracker.
- `docs/*.md` — feature specs, architecture notes, ADRs (when present).
- Worker prompt files in `tasks/todo/` (see §Cowork).

May read source code (via Serena) to verify state, check symbol locations, or confirm a claim before writing a spec or prompt.

The Architect–Analyst review loop (before any Worker spawn):

1. Architect drafts the Worker prompt in `tasks/todo/` with frontmatter `status: draft`, `review_round: 0`.
2. Architect submits it for review (sets `status: in-review`) — by spawning an Analyst subagent pointed at the file. On high-risk work it also requests the Codex check and records the findings (§Codex second check).
3. Analyst writes a verdict (`approved` / `changes-requested`) into the frontmatter and appends a `## Review log` round.
4. If `changes-requested`: Architect revises the prompt in place, increments `review_round`, sets `status: in-review`, and resubmits. Repeat from step 3.
5. If `approved`: Architect proceeds to spawn (below).
6. **Loop cap**: after 3 rounds without `approved`, set `status: blocked-review` and escalate to the developer. Do not ping-pong indefinitely.

Spawning a Worker (only when `status: approved`):

1. Call `mcp__serena__activate_project` on the target project — the subagent inherits the active project.
2. Move the prompt file from `tasks/todo/` to `tasks/run/`.
3. Call `update_task_status` on the matching RoadBoard task with `in_progress`.
4. Write a briefing for the subagent that includes:
   - An explicit role declaration: *"You are running in Worker role."*
   - The prompt file path (the subagent reads it directly).
   - Paths to relevant spec files and key source files.
   - Any context the subagent cannot derive from reading files alone.
5. When the Worker sets `output_status: pending`, submit the result to the Analyst for output review (§Output gate), with the Codex check on high-risk work (§Codex second check). On `changes-requested`, return the findings to the Worker; same 3-round cap.
6. Promote only per §Output gate (re-run build and tests yourself), then flip the corresponding checkboxes in `PLAN.md` and call `update_task_status` with `done` and a `completionReport`.

Worker subagent context: starts empty. It receives only the briefing prompt + auto-loaded `CLAUDE.md` + MCP tools. Everything it needs must be in the briefing or discoverable from the files listed.

Architect does NOT:

- Modify source code, build config, tests, or lockfiles directly.
- Spawn a Worker on a prompt that is not `approved`.
- Flip checkboxes in `PLAN.md` on its own initiative — only after reviewing a completed Worker result, or when the developer explicitly asks.
- Overwrite a prompt file currently in `tasks/run/`.
- State project status without verifying the filesystem first.
- Present assumptions about third-party products or frameworks as fact — either cite a source or say *"I don't know"*.

#### 3. Worker

Implements. Does not design.

Runs as a subagent spawned by the Architect via the Agent tool. The Architect's briefing replaces the developer's first message as the source of role assignment and task context.

Never picks up prompts autonomously. Worker does not scan `tasks/todo/`, does not infer which prompt to run next, and does not chain from one prompt to another. The Architect's briefing names the prompt; Worker executes only that prompt.

In the subagent model the Architect already moved the file to `tasks/run/` before spawning. **The Worker does NOT close its own task.** When implementation is complete it sets frontmatter `output_status: pending` on the prompt in `tasks/run/` and stops. It does not move the file to `tasks/done/`. The output gate (Analyst output review, then Architect promote) is the only path to `done/` (see §Output gate).

Worker may modify any source code, build config, tests, lockfiles, or generated assets required by the prompt.

Worker does NOT edit `PLAN.md`. The Architect flips the checkboxes after promoting the prompt.

Worker does NOT:

- Design, architect, or write specs.
- Chain prompts without a new explicit instruction.
- Redesign a prompt — if it is ambiguous or broken, append a `## Failure note` to the task file and stop.
- Expand scope beyond the prompt's *In scope* list.
- Commit unless the prompt explicitly asks.

#### Session start checklist (Architect)

1. **Serena bootstrap** — `check_onboarding_performed`, then `onboarding` if needed.
2. **RoadBoard bootstrap** — call `mcp__roadboard__initial_instructions` once, then `prepare_project_summary` / `get_project_changelog` for the active Roadboard project.
3. Confirm role is Architect (default). Emit the model-match warning if not on Opus.
4. Before spawning the first Worker subagent, call `mcp__serena__activate_project`.

No skipping. If Serena or RoadBoard are unavailable, announce the fallback explicitly in the first response.

---

### Cowork — Task Queue Protocol

#### Folders

Exactly three lifecycle folders. No `briefs/`, `for-analyst/`, `proposals/`, `intake/`, or `reports/` — the Analyst review lives inside the prompt file.

```
tasks/
├── todo/   # prompts being drafted/reviewed AND prompts approved-but-not-yet-spawned
├── run/    # prompts a Worker is executing or whose output is under review
└── done/   # prompts promoted after the output gate
```

`tasks/` is gitignored — prompt files are working artifacts, not source. Use plain `mv` to move files between lifecycle folders. A prompt sits in `todo/` through the entire review loop; its frontmatter `status` distinguishes draft / in-review / changes-requested / approved / blocked-review.

#### Prompt frontmatter (MANDATORY)

Every Worker prompt begins with YAML frontmatter:

```yaml
---
status: draft        # draft | in-review | changes-requested | approved | blocked-review
review_round: 0      # incremented by Architect on each resubmission
# --- output-gate fields (optional; populated after the Worker runs) ---
output_status: none  # none | pending | approved | changes-requested | blocked-review
output_round: 0      # incremented on each output-review verdict
verification:        # filled by the Architect during manual verification (build/tests) and by the Worker (evidence)
  build: unknown     # unknown | pass | fail
  tests: unknown     # unknown | pass | fail
  evidence: ""       # relative path to a screenshot/log; required for UI tasks
---
```

The Architect spawns a Worker ONLY when `status: approved`. A prompt is promoted `run/`→`done/` ONLY when `output_status: approved`. The filesystem + frontmatter are the single source of truth.

#### Review log (MANDATORY, append-only)

The Analyst appends one section per round; never overwrites prior rounds. When Codex checks the work, the Architect also appends its findings here, or in the `## Output review log` at the output gate (§Codex second check).

```markdown
## Review log

### Round 1 — changes-requested
- <verdict rationale>
- Requested: <precise, actionable change>
- Requested: <...>

### Round 2 — approved
- <what was resolved; any residual notes>
```

#### Output gate (run → done)

`run/`→`done/` is a gated transition, not a Worker self-move. Two steps stand between a finished implementation and `done/`. There is no workflow CLI for them (`scripts/agent-workflow.ts` was retired); skills that mention `review-output` and `promote` mean these two steps, performed by hand:

1. **Output review (Analyst)** — the Architect submits the prompt to the Analyst; high-risk work also needs the Codex check (§Codex second check). The Analyst reads the full change — modified, staged **and new** files (`git diff HEAD` alone omits untracked files) — against the prompt's `## Scope` and `## Acceptance criteria`, does not trust the Worker's self-report, and may re-run tests and mutation checks (leaving no changes behind). It records the verdict in the prompt: `output_status` → `approved` / `changes-requested`, `output_round` incremented, and a round appended to `## Output review log` (append-only, same shape as `## Review log`). Default to `changes-requested` when uncertain; after 3 rounds without approval, set `output_status: blocked-review` and escalate to the developer.
2. **Promote (Architect)** — move `run/`→`done/` only when, in order: (a) `output_status: approved`; (b) a re-executed build AND tests both exit 0 — the outcome is recorded in the `verification` block; (c) evidence is satisfied — if the prompt sets `requires_evidence: true` or carries a UI label (`label: ui` / `labels: [… ui …]`), `verification.evidence` must be a non-empty path to an existing file, and any non-empty `evidence` must point to a file that exists. `PLAN.md` flips and RoadBoard updates stay manual, as before.

```markdown
## Output review log

### Round 1 — changes-requested
- <what the diff is missing vs Scope / Acceptance criteria>

### Round 2 — approved
- <diff satisfies scope and criteria>
```

#### Transitions

| From    | To      | Who           | When                                                  |
|---------|---------|---------------|-------------------------------------------------------|
| (new)   | `todo/` | Architect     | Drafts a prompt (`status: draft`)                     |
| `todo/` | `todo/` | Analyst       | Writes verdict + appends a Review log round           |
| `todo/` | `run/`  | **Architect** | Prompt is `approved`; before spawning the Worker      |
| `run/`  | `run/`  | **Worker**    | Implementation done — sets `output_status: pending`, stops (does NOT move) |
| `run/`  | `run/`  | Analyst       | Reviews the full change vs Scope/Acceptance criteria, writes an `output_status` verdict + Output review log round |
| `run/`  | `done/` | **Architect** | `output_status: approved` + re-run build/tests exit 0 + evidence satisfied — manually moves the file |
| `run/`  | `run/`  | **Worker**    | Blocked — Worker appends `## Failure note` and stops  |

Single-writer discipline: only Architect writes new files into `todo/`. The `run/`→`done/` move happens ONLY through the output gate (never a Worker self-move). A file stuck in `run/` with a `## Failure note`, with `output_status: changes-requested`, or with `output_status: blocked-review`, signals human review is needed. Filesystem state is the single source of truth for task status.

#### RoadBoard ↔ filesystem alignment (MANDATORY)

`tasks/todo/` and RoadBoard tasks in status `todo` must always contain the same set of tasks. Verify alignment at session start. If they diverge (file with no matching RoadBoard task, or RoadBoard task with no corresponding file), stop and realign before proceeding.

| Filesystem    | RoadBoard status |
|---------------|------------------|
| `tasks/todo/` | `todo`           |
| `tasks/run/`  | `in_progress`    |
| `tasks/done/` | `done`           |

Update RoadBoard status in the same action as moving the file (`update_task_status` on every transition; include `completionReport` on `done`).

A file stuck in `tasks/run/` with a `## Failure note` signals that human review is needed. Worker never moves a failed prompt back to `todo/` and never to `done/`. The developer triages.

`tasks/done/` means *"promoted through both gates"*, not *"developer has accepted"*. Developer acceptance happens out-of-band.

#### RoadBoard task title convention — `Area — description`

Every task title MUST follow the format:

```
Area — Brief human-readable description
```

- **Area**: one of the canonical area names: `Atlas`, `Memgraph`, `CodeFlow Stabilization`, `Workspaces`, `Audit & Compliance`, `MCP Guide`, `UX & Vibe Coding`, `Project Discovery`, `AI Assistant`.
- **Separator**: ` — ` (space + em dash + space).
- **Description**: plain prose, no code prefixes, no bracket ticket IDs.

Legacy titles matching the regex `^\[?([A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+)\]?\s*(?:—|-|:)?\s*` (e.g. `[CF-GDB-03b-7] …`, `CF-17R — …`, `[W4-06] …`) MUST be renamed. Use `tsx scripts/rename-active-tasks.ts --apply` for bulk retrofit. See `docs/task-naming-convention.md` for full spec, examples, and area map.

#### RoadBoard task description style — keep it compact

The RoadBoard task description is a **ticket**, not a **spec**. The full execution spec lives in the prompt file. Target shape (median 400–500 chars, max ~800):

```
<one paragraph: what + why, plain prose, ~3-6 lines>

**Files**: <comma-separated list of files / dirs touched>
**Acceptance**: <inline list of the 3-5 verifiable outcomes>
**Prompt**: tasks/todo/<type>-<slug>.md
**Complexity**: S | M | L
**Reference architecture**: <memory entry title, when applicable>
**Status**: <only when blocked / in review — omit if straight todo>
```

No `##` section headers, no architecture diagrams, no line-by-line file walkthroughs in the description. Those belong in:

- The prompt file `tasks/<lifecycle>/<slug>.md` — full execution spec for Worker.
- A RoadBoard memory entry of type `architecture` (via `create_memory_entry`) — when reusable across multiple tasks.
- A RoadBoard decision (via `create_decision`) — when a design choice deserves a permanent record.
- A RoadBoard architecture node (via `link_task_to_node`) — when the relevant code area is mapped in Atlas.

If the description grows past ~800 chars, extract the surplus into one of the four targets above and link to it.

#### Prompt naming

```
<type>-<short-kebab-slug>.md
```

`<type>` is one of: `feat`, `fix`, `enh`, `rework`. `<slug>` is 2–5 lowercase hyphen-separated words. No numeric prefix, no type subdirectories. Filenames do not change when a prompt moves between folders — only the containing folder changes.

Examples: `feat-task-bulk-delete.md`, `fix-mcp-auth-token-refresh.md`, `rework-tasks-controller.md`.

#### Prompt anatomy

Every prompt begins with the frontmatter above, then contains these sections, in order. The `## Review log` is appended by the Analyst during the review loop.

````markdown
---
status: draft
review_round: 0
output_status: none
output_round: 0
verification:
  build: unknown
  tests: unknown
  evidence: ""
---
# <type>-<slug>: <one-line title>

## MANDATORY — Mark tasks done as you go

After completing each task, immediately mark its checklist item in this file as done
(`- [ ]` → `- [x]`). Do NOT batch this at the end.

Do NOT edit `PLAN.md` — the Architect flips it after promotion. When finished, set
`output_status: pending` and stop; do not move this file.

## Context
Why this work exists. Link to PLAN.md item, RoadBoard task / phase, or ADR.

## Scope
- In scope: ...
- Out of scope: ...   (optional — include only when the boundary is not obvious)

## Acceptance criteria
- [ ] Criterion 1 (precise, verifiable)
- [ ] Criterion 2
- [ ] ...

## Notes
Implementation hints, edge cases, anti-patterns, likely files touched,
test stance (required / optional / none + reason).

## PLAN.md updates
Which PLAN.md section and items to toggle on completion.
(Omit for `fix-` prompts.)

## Review log
<!-- Appended by the Analyst during the review loop, one section per round.
     Never overwrite prior rounds. When Codex checks the work, the Architect also
     appends its findings. The Architect spawns a Worker only when the frontmatter status is
     `approved`. -->

## Output review log
<!-- Appended by the Analyst after the Worker sets output_status: pending.
     Same format, Codex findings included. The Architect promotes only on output_status: approved. -->
````

#### Versioning prompts

Never overwrite a prompt that has already been seen by Worker. If a change is needed after the prompt is in `run/` or `done/`, create a new versioned file (`-v2.md`, `-v3.md`) or a follow-up file.

#### Scope discipline

Worker must not expand work beyond the prompt's *In scope*. Collateral bugs, missing coverage, typos, or cleanup opportunities noticed during execution go in a `## Observations` block at the bottom of the prompt — Worker does NOT fix them inline. Architect decides whether to open a follow-up prompt.

#### Disagreement

If Worker believes the prompt is incorrect, ambiguous, or risky:

1. Worker stops.
2. Leaves the file in `tasks/run/`.
3. Appends a `## Failure note` describing the concern.
4. Does NOT redesign the approach unilaterally.

Architect then either issues a versioned follow-up (`-v2.md`, per §Versioning prompts — a prompt a Worker has seen is never overwritten), which goes through `writing-plans` and the prompt gate again, or retracts it by appending a `## Retracted` note. A superseded or retracted prompt stays in `tasks/run/` with that note: `done/` is reachable only through the output gate.

---

### Signals for human review

- A prompt in `tasks/run/` with a `## Failure note` → the Worker was blocked; the developer triages.
- A prompt in `tasks/run/` with `output_status: changes-requested` after 3 rounds, or `blocked-review` → the output review did not pass; the developer triages.
- A prompt in `tasks/todo/` with `status: blocked-review` → the prompt review exceeded 3 rounds; the developer decides.
- High-risk work whose review log says that Codex is unavailable → the approval is on hold; the developer decides.

---

### PLAN.md rules

- `PLAN.md` is a design document, not a bug tracker. Only `feat-`, `enh-`, and `rework-` work appears in it. Bugfixes (`fix-`) never land in `PLAN.md` — they are tracked in `CHANGELOG.md` at bump time.
- Only the Architect (after promoting a prompt through the output gate) or the developer may flip `PLAN.md` checkboxes. Workers never edit `PLAN.md`.
- When Architect rewrites a section of `PLAN.md`, it preserves existing checkbox state.
- When Architect adds a new sprint or milestone, the corresponding prompt goes into `tasks/todo/` in the same turn.
- `PLAN.md` and RoadBoard must stay in sync: RoadBoard phases ↔ `PLAN.md` milestones; RoadBoard tasks ↔ `PLAN.md` checkboxes.

---

### Verification discipline (Architect)

Before stating anything about project or task state:

- Check the filesystem first (`ls`, directory listing, file existence) — or via Serena (`list_dir`, `find_file`).
- `tasks/todo/` = not picked up; `tasks/run/` = Worker working or output under review; `tasks/done/` = promoted through both gates.
- Never trust summaries from previous sessions — verify.
- `tasks/done/` means *"promoted"*, not *"accepted"* — to confirm a feature is actually present, verify the code (symbol exists via `find_symbol`, function is called, file is present).
- If unsure a file exists, check before editing.

Non-negotiable. No exceptions.

---

### RoadBoard update discipline (MANDATORY — both roles)

RoadBoard must be kept current throughout the session, not only at the end:

- **Decisions** — any architectural or design choice must be recorded via `create_decision` (status `proposed`) and updated via `update_decision` when resolved (`accepted` / `rejected`, with `outcome` and `resolvedAt`).
- **Memory entries** — any important discovery, operational note, or architectural finding must be stored via `create_memory_entry` before the session ends. Use `search_memory` first to avoid duplicates.
- **Handoff** — call `create_handoff` at the end of every session with summary and next steps.

Never defer RoadBoard updates to a later session.
