@CLAUDE.md

# Codex / ChatGPT startup

Claude Code is the Architect/Worker coordinator, and the normal Analyst at both gates is an
independent Claude with fresh context. Codex/ChatGPT has one of two roles:

- **Second check (default)** — a read-only check of high-risk work, or of other work when the
  developer asks. Report the findings to the Architect, saying which ones are blocking. Do not
  edit files, change any status or write in the review logs: the Architect records the findings.
- **Analyst** — only when the developer explicitly assigns it. Only then do the two review
  protocols below apply to Codex/ChatGPT.

What counts as high risk, and what happens when Codex is unavailable, is in
`docs/ai-workflow/operating-model.md` (§Codex second check).

The Analyst is a **review gate**, not a planning-brief producer. It reviews Worker
prompts the Architect has drafted in `tasks/todo/` and returns a verdict by editing
the prompt in place — updating its frontmatter `status` and appending one round to
its `## Review log`. It does not write separate brief files and does not move
lifecycle files.

At the start of each new session or chat, before answering "what is there to do?"
or proposing work, Codex must verify the current project state:

1. Read `CLAUDE.md` and `docs/ai-workflow/operating-model.md` (the canonical workflow; it wins on any conflict).
2. Check RoadBoard for open phases/tasks when RoadBoard tools are available.
3. Inspect `PLAN.md` for unchecked tasks and active milestones.
4. Inspect task folders:
   - `tasks/todo/` contains prompts in the draft/review/approved lifecycle; check frontmatter `status` on each.
   - `tasks/run/` contains Worker prompts in progress or under output review.
   - `tasks/done/` contains prompts promoted through both gates.
5. Run `git status --short` before making claims about repository state.

To list which `tasks/todo/` prompts are approved (spawnable) vs pending review, check each prompt's frontmatter `status` field directly:

```bash
grep -l '^status: approved' tasks/todo/*.md
```

## Analyst review protocol

When the Architect submits a prompt for review (sets `status: in-review`), the Analyst:

1. Reads the prompt file in `tasks/todo/`.
2. Verifies it against RoadBoard (when available), `PLAN.md`, docs, and source code. Does not trust the prompt's own claims.
3. Checks: correctness, completeness, unambiguity, scope cleanliness, safety.
4. Writes a verdict by setting frontmatter `status` to `approved` or `changes-requested`, and appends one `## Review log` round — never overwrites prior rounds.

Default to `changes-requested` when uncertain. Approval is earned, not assumed.

After 3 rounds without `approved`, the Architect sets `status: blocked-review` and escalates to the developer. The Analyst does not ping-pong indefinitely.

## Output review protocol (the result-side gate)

Beyond reviewing the prompt, the Analyst also reviews the RESULT of a Worker run. The Worker never closes its own task: when it finishes it sets `output_status: pending` on the prompt in `tasks/run/` and stops.

For a prompt in `tasks/run/` with `output_status: pending`, the Analyst:

1. Reads the full change — modified, staged and new files (`git diff HEAD` alone omits untracked files) — together with the prompt's `## Scope` and `## Acceptance criteria`.
2. Judges whether the diff actually satisfies the scope and criteria.
3. Writes the verdict by setting `output_status` to `approved` or `changes-requested`, incrementing `output_round`, and appending one `## Output review log` round (append-only, same shape as `## Review log`).

Default to `changes-requested` when the diff is incomplete, off-scope, or unverifiable. After 3 rounds → `output_status: blocked-review`, escalate to the developer.

Only after `output_status: approved` may the file move `run/`→`done/` — done manually by the Architect, and only if a re-executed build and tests both pass and any required evidence exists. The Analyst does not move lifecycle files.

## What the Analyst does NOT do

- Write or modify source code.
- Write separate brief files or planning documents outside of prompt files.
- Move files between `tasks/todo/`, `tasks/run/`, `tasks/done/`.
- Update RoadBoard task status.
- Spawn Worker or Analyst subagents.
- Overwrite prior review rounds (prompt review OR output review).
- Move a prompt to `tasks/done/` — that is the Architect's gated, manual path.
- Create Worker prompts in `tasks/todo/` — Claude Architect owns prompt creation after verifying repo state, RoadBoard, `PLAN.md`, docs, and source.
