import { describe, it, expect, vi, afterEach } from "vitest";
import {
  stripFrontmatter,
  extractTitleLine,
  extractSection,
  splitRounds,
  isChangesRequestedRound,
  buildLessonId,
  capBody,
  buildLesson,
  readArgValue,
  postMemoryEntry,
  applyLessons,
} from "./index-done-prompts.js";

// ---------------------------------------------------------------------------
// Synthetic fixtures (never real prompt content — repo is public)
// ---------------------------------------------------------------------------

const NO_LESSONS_PROMPT = `---
status: approved
review_round: 1
---
# fix-example-slug: a synthetic fixture with no lessons

## Context

Some context.

## Scope

- In scope: nothing real.

## Acceptance criteria

- [x] Done.

## Notes

Nothing notable.
`;

const APPROVED_ONLY_REVIEW_LOG_PROMPT = `---
status: approved
review_round: 1
---
# feat-example-slug: a synthetic fixture with an approved-only review log

## Context

Some context.

## Review log

### Round 1 — approved

Verdict: approved. Everything checked out on first pass.
`;

const VERDICT_IN_BODY_PROMPT = `---
status: approved
review_round: 2
---
# feat-verdict-in-body: a synthetic fixture mirroring the real bare-heading pattern

## Review log

### Round 1

Verdict: changes-requested.

Some detailed explanation of what was wrong, referencing a fake source file
\`packages/example/src/example.ts\`.

### Round 2

Verdict: approved.

Everything resolved, including the changes-requested items from round 1.
`;

const MIXED_SECTIONS_PROMPT = `---
status: approved
review_round: 2
output_status: approved
output_round: 1
---
# feat-mixed-sections: a synthetic fixture with every kind of lesson section

## Observations

- A synthetic observation about a collateral finding.

## Failure note

Worker stopped because the fixture prompt was ambiguous about X.

## Review log

### Round 1 — changes-requested

- A synthetic requested change.

### Round 2 — approved

- Resolved the changes-requested of round 1.

## Output review log

### Round 1

Verdict: changes-requested.

The diff was missing a synthetic acceptance criterion.

### Round 2 — approved

- The diff now satisfies scope and criteria.
`;

// ---------------------------------------------------------------------------
// stripFrontmatter / extractTitleLine
// ---------------------------------------------------------------------------

describe("stripFrontmatter", () => {
  it("removes a leading YAML frontmatter block", () => {
    const stripped = stripFrontmatter(NO_LESSONS_PROMPT);

    expect(stripped.startsWith("# fix-example-slug")).toBe(true);
  });

  it("returns content unchanged when there is no frontmatter", () => {
    expect(stripFrontmatter("# just a title\n\nbody")).toBe("# just a title\n\nbody");
  });
});

describe("extractTitleLine", () => {
  it("extracts the frontmatter-free title line", () => {
    expect(extractTitleLine(NO_LESSONS_PROMPT)).toBe(
      "fix-example-slug: a synthetic fixture with no lessons"
    );
  });

  it("returns null when no title line is present", () => {
    expect(extractTitleLine("no heading here")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// extractSection
// ---------------------------------------------------------------------------

describe("extractSection", () => {
  it("extracts a section body up to the next heading", () => {
    const section = extractSection(NO_LESSONS_PROMPT, "Context");

    expect(section).toBe("Some context.");
  });

  it("returns null when the section is absent", () => {
    expect(extractSection(NO_LESSONS_PROMPT, "Observations")).toBeNull();
  });

  it("does not confuse 'Review log' with 'Output review log'", () => {
    const section = extractSection(MIXED_SECTIONS_PROMPT, "Review log");

    expect(section).not.toContain("Output review log");
    expect(section).toContain("Round 1 — changes-requested");
  });
});

// ---------------------------------------------------------------------------
// splitRounds / isChangesRequestedRound
// ---------------------------------------------------------------------------

describe("splitRounds", () => {
  it("splits a section into one block per round", () => {
    const section = extractSection(VERDICT_IN_BODY_PROMPT, "Review log")!;
    const rounds = splitRounds(section);

    expect(rounds).toHaveLength(2);
    expect(rounds[0].heading).toBe("### Round 1");
    expect(rounds[1].heading).toBe("### Round 2");
  });
});

describe("isChangesRequestedRound", () => {
  it("detects verdict in the heading", () => {
    const round = { heading: "### Round 1 — changes-requested", block: "### Round 1 — changes-requested\n- x" };

    expect(isChangesRequestedRound(round)).toBe(true);
  });

  it("detects verdict only in the body (bare heading + 'Verdict: changes-requested.')", () => {
    const round = {
      heading: "### Round 1",
      block: "### Round 1\n\nVerdict: changes-requested.\n\nDetails.",
    };

    expect(isChangesRequestedRound(round)).toBe(true);
  });

  it("does not match an approved round that merely references a prior changes-requested", () => {
    const round = {
      heading: "### Round 2",
      block: "### Round 2\n\nVerdict: approved.\n\nResolved the changes-requested of round 1.",
    };

    expect(isChangesRequestedRound(round)).toBe(false);
  });

  it("does not match a heading-only mention without a verdict line", () => {
    const round = {
      heading: "### Round 3",
      block: "### Round 3\n\nNo verdict line here, just prose about changes-requested history.",
    };

    expect(isChangesRequestedRound(round)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// buildLessonId
// ---------------------------------------------------------------------------

describe("buildLessonId", () => {
  it("builds a plain lesson id for a short slug", () => {
    expect(buildLessonId("feat-mixed-sections")).toBe("lesson-feat-mixed-sections");
  });

  it("truncates and hashes when the id would exceed 64 chars", () => {
    const longSlug = "feat-" + "a".repeat(80);
    const id = buildLessonId(longSlug);

    expect(id.length).toBeLessThanOrEqual(64);
    expect(id.startsWith("lesson-")).toBe(true);
    expect(id).toMatch(/-[0-9a-f]{8}$/);
  });

  it("is deterministic for the same long slug", () => {
    const longSlug = "feat-" + "b".repeat(80);

    expect(buildLessonId(longSlug)).toBe(buildLessonId(longSlug));
  });
});

// ---------------------------------------------------------------------------
// capBody
// ---------------------------------------------------------------------------

describe("capBody", () => {
  it("leaves short bodies untouched", () => {
    expect(capBody("short")).toBe("short");
  });

  it("truncates long bodies with a marker, capped at 4000 chars", () => {
    const long = "x".repeat(5000);
    const capped = capBody(long);

    expect(capped.length).toBe(4000);
    expect(capped.endsWith("[...truncated]")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// buildLesson
// ---------------------------------------------------------------------------

describe("buildLesson", () => {
  it("skips a prompt with no lesson sections", () => {
    expect(buildLesson("tasks/done/fix-example-slug.md", NO_LESSONS_PROMPT)).toBeNull();
  });

  it("skips a prompt whose review log has only approved rounds", () => {
    expect(
      buildLesson("tasks/done/feat-example-slug.md", APPROVED_ONLY_REVIEW_LOG_PROMPT)
    ).toBeNull();
  });

  it("extracts a round whose verdict is only in the body", () => {
    const lesson = buildLesson("tasks/done/feat-verdict-in-body.md", VERDICT_IN_BODY_PROMPT);

    expect(lesson).not.toBeNull();
    expect(lesson!.sectionCounts.reviewLogRounds).toBe(1);
    expect(lesson!.body).toContain("Round 1");
    expect(lesson!.body).not.toContain("Round 2");
  });

  it("extracts every kind of section from a mixed prompt", () => {
    const lesson = buildLesson("tasks/done/feat-mixed-sections.md", MIXED_SECTIONS_PROMPT);

    expect(lesson).not.toBeNull();
    expect(lesson!.id).toBe("lesson-feat-mixed-sections");
    expect(lesson!.title).toBe("Lessons — feat-mixed-sections");
    expect(lesson!.sectionCounts).toEqual({
      observations: 1,
      failureNote: 1,
      reviewLogRounds: 1,
      outputReviewLogRounds: 1,
    });
    expect(lesson!.body).toContain("## Observations");
    expect(lesson!.body).toContain("## Failure note");
    expect(lesson!.body).toContain("## Review log (changes-requested)");
    expect(lesson!.body).toContain("## Output review log (changes-requested)");
  });

  it("produces a truncated, hashed id for a very long slug", () => {
    const longFileName = "tasks/done/feat-" + "z".repeat(100) + ".md";
    const lesson = buildLesson(longFileName, MIXED_SECTIONS_PROMPT);

    expect(lesson).not.toBeNull();
    expect(lesson!.id.length).toBeLessThanOrEqual(64);
    expect(lesson!.id).toMatch(/^lesson-.*-[0-9a-f]{8}$/);
  });
});

// ---------------------------------------------------------------------------
// readArgValue
// ---------------------------------------------------------------------------

describe("readArgValue", () => {
  it("reads a space-separated flag value", () => {
    expect(readArgValue(["--file", "tasks/done/x.md", "--apply"], "--file")).toBe(
      "tasks/done/x.md"
    );
  });

  it("reads an equals-separated flag value", () => {
    expect(readArgValue(["--project=abc123"], "--project")).toBe("abc123");
  });

  it("returns undefined when the flag is absent", () => {
    expect(readArgValue(["--apply"], "--project")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// postMemoryEntry / applyLessons — mocked fetch
// ---------------------------------------------------------------------------

describe("postMemoryEntry + applyLessons (mocked fetch)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the same deterministic id across two runs for the same prompt", async () => {
    const lesson = buildLesson("tasks/done/feat-mixed-sections.md", MIXED_SECTIONS_PROMPT)!;
    const calls: unknown[] = [];

    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      calls.push(JSON.parse(init.body as string));
      return new Response(JSON.stringify({ id: lesson.id }), { status: 201 });
    });

    vi.stubGlobal("fetch", fetchMock);

    const errors1 = await applyLessons([lesson], "project-1", "http://api.test", "token");
    const errors2 = await applyLessons([lesson], "project-1", "http://api.test", "token");

    expect(errors1).toBe(0);
    expect(errors2).toBe(0);
    expect(calls).toHaveLength(2);
    expect((calls[0] as { id: string }).id).toBe((calls[1] as { id: string }).id);
    expect((calls[0] as { id: string }).id).toBe(lesson.id);
  });

  it("throws naming the missing grant on a 403 response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("forbidden", { status: 403 }))
    );

    await expect(
      postMemoryEntry(
        { id: "lesson-x", projectId: "p1", type: "learning", title: "t", body: "b" },
        "http://api.test",
        "token"
      )
    ).rejects.toThrow(/memory\.write/);
  });

  it("applyLessons surfaces a non-zero error count on a 401/403 response", async () => {
    const lesson = buildLesson("tasks/done/feat-mixed-sections.md", MIXED_SECTIONS_PROMPT)!;

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("unauthorized", { status: 401 }))
    );

    const errors = await applyLessons([lesson], "project-1", "http://api.test", "token");

    expect(errors).toBe(1);
  });
});
