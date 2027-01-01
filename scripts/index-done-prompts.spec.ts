import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from "vitest";
import { execFile, spawnSync } from "child_process";
import { createServer } from "http";
import type { AddressInfo } from "net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { fileURLToPath } from "url";
import {
  extractSection,
  splitRounds,
  isChangesRequestedRound,
  buildLessonId,
  capBody,
  buildLesson,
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
// What the person reads is what is sent
// ---------------------------------------------------------------------------

describe("fenced verdicts and text cleaning", () => {
  it("does not count a verdict quoted in a fence or in the middle of a line", () => {
    const block = "### Round 2\n\n```\nVerdict: changes-requested.\n```";
    const inline = "### Round 2\n\nThe old verdict: changes-requested was resolved.";

    expect(isChangesRequestedRound({ heading: "### Round 2", block })).toBe(false);
    expect(isChangesRequestedRound({ heading: "### Round 2", block: inline })).toBe(false);
  });

  it.each([
    ["approved (changes-requested from round 1 resolved)", false],
    ["changes-requested, later approved", true],
    ["unapproved", true],
    ["approvedness", true],
    ["approved_by", true],
    ["not_approved", true],
    ["__changes-requested__", true],
    ["__approved__ (changes-requested resolved)", false],
  ])("lets the first whole verdict word of the heading decide: %s", (words, expected) => {
    const heading = `### Round 2 — ${words}`;
    const block = `${heading}\n\nVerdict: changes-requested.`;

    expect(isChangesRequestedRound({ heading, block })).toBe(expected);
  });

  it("returns every section with the same heading, in order", () => {
    const content = "## Failure note\n\nfirst\n\n## Failure note\n\n## Other\n\nx\n\n## Failure note\n\nlast\n";

    expect(extractSection(content, "Failure note")).toBe("first\n\nlast");
  });

  it("does not cut a surrogate pair in half in a long id", () => {
    const id = buildLessonId(`${"a".repeat(47)}😀${"b".repeat(20)}`);

    expect(id).toMatch(/^lesson-a{47}-[0-9a-f]{8}$/);
  });

  it("does not give two file names the same id", () => {
    const lesson = buildLesson("tasks/done/feat-x\u200b.md", MIXED_SECTIONS_PROMPT)!;

    expect(lesson.id).not.toBe("lesson-feat-x");
  });

  it("does not cut a surrogate pair in half", () => {
    const head = "x".repeat(3983);

    expect(capBody(`${head}😀${"y".repeat(100)}`)).toBe(`${head}\n\n[...truncated]`);
  });

  it("removes control and format characters, keeping accents, tabs and emoji", () => {
    const content = "## Observations\r\n\r\na\u001b[8mb\rc\u200bd\u202ee\r\n\tè 🙂\r\n";
    const lesson = buildLesson("tasks/done/feat-x.md", content)!;

    expect(lesson.body).toBe("## Observations\n\na[8mbcde\n\tè 🙂");
    expect(lesson.id).toBe("lesson-feat-x");
    expect(lesson.title).toBe("Lessons — feat-x");
  });
});

// ---------------------------------------------------------------------------
// Fenced code blocks
// ---------------------------------------------------------------------------

describe("headings inside fenced code blocks", () => {
  it("ignores a fenced section heading and takes the real one", () => {
    const content = "```md\n## Observations\n\ntemplate\n```\n\n## Observations\n\nreal\n";

    expect(extractSection(content, "Observations")).toBe("real");
  });

  it("keeps fenced content unchanged and does not stop at a fenced heading", () => {
    const fenced = "~~~\n## Not a heading\n~~~";
    const content = `## Observations\n\n${fenced}\n\nafter\n\n## Next\n`;

    expect(extractSection(content, "Observations")).toBe(`${fenced}\n\nafter`);
  });

  it("handles a 3-backtick fence nested in a 4-backtick one, with CRLF line ends", () => {
    const content = "````md\n```\n## Observations\n```\n## Observations\n````\n## Observations\nreal\n";

    expect(extractSection(content, "Observations")).toBe("real");
    expect(extractSection(content.replace(/\n/g, "\r\n"), "Observations")).toBe("real");
  });

  it("does not close on another character or on a fence followed by text", () => {
    const content = "```\n~~~\n``` text\n## Observations\n";

    expect(extractSection(content, "Observations")).toBeNull();
  });

  it("runs an unclosed fence to the end of the text", () => {
    expect(extractSection("  ```\n## Observations\n\ntemplate\n", "Observations")).toBeNull();
  });

  it("does not treat a line with inline backticks as an opener", () => {
    expect(extractSection("``` a `b`\n## Observations\nreal\n", "Observations")).toBe("real");
  });

  it("ignores a fenced round heading", () => {
    const section = "### Round 1\n\n```\n### Round 9\n```";

    expect(splitRounds(section)).toEqual([{ heading: "### Round 1", block: section }]);
  });
});

// ---------------------------------------------------------------------------
// Lists, round headings, body verdicts
// ---------------------------------------------------------------------------

describe("fences opened in lists", () => {
  it.each([
    ["- ~~~js", "~~~"],
    ["1. ```js", "```"],
    ["1) ```", "```"],
    ["- - ```", "```"],
    ["- [x] ```js", "```"],
    ["* [ ] ~~~", "~~~"],
  ])("keeps the later lesson after '%s'", (opener, closer) => {
    const content = `## Context\n\n${opener}\n## Failure note\n  ${closer}\n\n## Review log\n\n### Round 1 — changes-requested\n\n- kept\n`;
    const lesson = buildLesson("tasks/done/feat-x.md", content)!;

    expect(lesson.body).toContain("- kept");
    expect(lesson.sectionCounts.failureNote).toBe(0);
  });

  it("does not take a checkbox without a list marker as part of a fence", () => {
    expect(extractSection("[x] ```\n## Observations\nreal\n", "Observations")).toBe("real");
  });
});

describe("rounds and verdicts", () => {
  const counted = (block: string) =>
    splitRounds(block).filter(isChangesRequestedRound).map((r) => r.block);

  it("keeps other ### headings inside the round", () => {
    const requested = "### Round 1 — changes-requested\n\n### Blocking\n\n- finding";
    const approved = "### Round 2 — approved\n\n### Reply on changes-requested\n\n- done";

    expect(counted(`${requested}\n\n${approved}`)).toEqual([requested]);
  });

  const X = "changes-requested";

  it.each<[string, boolean]>([
    [`Verdict: ${X}`, true],
    [`**Verdict:** ${X}`, true],
    [`__Verdict:__ ${X}`, true],
    [`***Verdict***: ${X}`, true],
    [`**Verdict** ${X}`, true],
    [`#### Verdict: ${X}`, true],
    [`1. Verdict: ${X}`, true],
    [`- Verdict: \`${X}\``, true],
    [`Verdict — ${X}`, true],
    [`_Verdict: ${X}_`, true],
    [`Verdict:\n> approved\nVerdict: ${X}`, true],
    [`- Verdict: approvedBy is missing.\n\nVerdict: ${X}`, true],
    [`- Verdict: approved_by is missing.\n\nVerdict: ${X}`, true],
    [`Verdict:\n- approved items are listed below\nVerdict: ${X}`, true],
    [`- Verdict approved by mistake in the previous draft.\n\nVerdict: ${X}`, true],
    [`Verdict:\n> ${X}\nVerdict: approved`, false],
    [`Verdict: approved.\n\n- Verdict: ${X} of round 1 is resolved.`, false],
    [`> Verdict: ${X}\n\nVerdict: approved`, false],
    [`No verdict line here, just prose about ${X} history.`, false],
  ])("reads the body verdict of %j as lesson: %s", (text, lesson) => {
    expect(counted(`### Round 1\n\n${text}`)).toHaveLength(lesson ? 1 : 0);
  });

  it("does not open a round when a letter touches the number", () => {
    const block = "### Round 1 — changes-requested\n\n### Round 1st installment only\n\n- finding";

    expect(counted(block)).toEqual([block]);
    expect(splitRounds("### Round 1\n### Round 12 — approved\n### Round 1: approved\n### Round 1_")).toHaveLength(4);
  });

  it("does not open a round on a heading without a number", () => {
    const block = "### Round 1 — changes-requested\n\n### Round-trip tests\n\n- finding";

    expect(counted(block)).toEqual([block]);
  });

  it("matches section headings without regard to case", () => {
    expect(extractSection("## Failure Note\n\nlost\n", "Failure note")).toBe("lost");
  });
});

// ---------------------------------------------------------------------------
// Command line (subprocess, no network)
// ---------------------------------------------------------------------------

const SCRIPT = fileURLToPath(new URL("./index-done-prompts.ts", import.meta.url));

function runScript(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...args], {
    encoding: "utf-8",
    env: { PATH: process.env["PATH"], ...env },
  });
}

describe("command line", { timeout: 30_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "lessons-"));
  const file = join(dir, "feat-mixed-sections.md");
  writeFileSync(file, MIXED_SECTIONS_PROMPT);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("prints every lesson as --apply would send it, then the summary, with no env vars", () => {
    const lesson = buildLesson(file, MIXED_SECTIONS_PROMPT)!;
    const { status, stdout } = runScript(["--dir", dir]);

    expect(status).toBe(0);
    expect(stdout).toContain(
      `--- LESSON ${file} ---\nid: ${lesson.id}\ntitle: ${lesson.title}\nbody:\n${lesson.body}\n\n--- SUMMARY ---`
    );
    expect(stdout).toContain("Files with lessons       : 1");
  });

  it.each([
    ["an unknown flag", ["--aply"]],
    ["a positional argument", ["apply"]],
    ["--file without a value", ["--file"]],
    ["--file followed by a flag", ["--file", "--apply"]],
    ["an empty --file=", ["--file=", "--dir", dir]],
    ["a missing --file", ["--file", join(dir, "absent.md")]],
    ["a missing --dir", ["--dir", join(dir, "absent")]],
  ])("rejects %s with one line", (_name, args) => {
    const { status, stderr } = runScript(args);

    expect(status).toBe(1);
    expect(stderr).toMatch(/^Error: [^\n]+\n$/);
    expect(stderr).not.toContain("\\u{a}");
  });

  it("rejects --apply with --dry-run, even with a complete configuration", () => {
    const { status, stderr } = runScript(["--apply", "--dry-run", "--project", "p1", "--file", file], {
      ROADBOARD_API_URL: "http://127.0.0.1:1",
      ROADBOARD_API_TOKEN: "fake-token",
    });

    expect(status).toBe(1);
    expect(stderr).toContain("cannot be used together");
  });

  it("does not print a token with an inner newline", () => {
    const { status, stdout, stderr } = runScript(["--apply", "--project", "p1", "--file", file], {
      ROADBOARD_API_URL: "http://127.0.0.1:1",
      ROADBOARD_API_TOKEN: "  fake-head\nfake-tail\n",
    });

    expect(status).toBe(1);
    expect(stderr).toContain("POST /memory failed: request not completed");
    expect(stdout + stderr).not.toMatch(/fake-head|fake-tail/);
  });
});

// ---------------------------------------------------------------------------
// Hidden characters in paths (subprocess, local server)
// ---------------------------------------------------------------------------

describe("hidden characters in paths", { timeout: 30_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), "lessons-names-"));
  const requests: { id: string; authorization?: string }[] = [];
  const payloads: { id: string; title: string; body: string }[] = [];
  const server = createServer((req, res) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => {
      payloads.push(JSON.parse(data));
      requests.push({ id: JSON.parse(data).id, authorization: req.headers.authorization });
      res.writeHead(201).end();
    });
  });

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });

  afterAll(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });

  function makeDir(names: string[], prefix = "case-"): string {
    const dir = mkdtempSync(join(root, prefix));
    names.forEach((name) => writeFileSync(join(dir, name), MIXED_SECTIONS_PROMPT));

    return dir;
  }

  // Asynchronous, so that the server in this process can answer.
  function runAsync(args: string[]) {
    const { port } = server.address() as AddressInfo;
    const env = {
      PATH: process.env["PATH"],
      ROADBOARD_API_URL: `http://127.0.0.1:${port}`,
      ROADBOARD_API_TOKEN: "  fake-token \n",
    };

    return new Promise<{ status: unknown; stdout: string; stderr: string }>((resolve) => {
      execFile(process.execPath, ["--import", "tsx", SCRIPT, ...args], { env }, (err, stdout, stderr) =>
        resolve({ status: err ? err.code : 0, stdout, stderr })
      );
    });
  }

  async function expectRefused(args: string[], escaped: string) {

    for (const mode of [[], ["--apply", "--project", "p1"]]) {
      requests.length = 0;
      const { status, stdout, stderr } = await runAsync([...args, ...mode]);

      expect(status).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toMatch(/^Error: [^\p{Cc}\p{Cf}]+\n$/u);
      expect(stderr).toContain(escaped);
      expect(requests).toEqual([]);
    }
  }

  it("refuses the whole directory when one name has a zero-width character", async () => {
    await expectRefused(["--dir", makeDir(["feat-x.md", "feat-x\u200b.md"])], "feat-x\\u{200b}.md");
  });

  it("refuses such a name given with --file", async () => {
    const dir = makeDir(["feat-x\u200b.md"]);

    await expectRefused(["--file", join(dir, "feat-x\u200b.md")], "feat-x\\u{200b}.md");
  });

  it("refuses such a --dir, even with no file in it", async () => {
    await expectRefused(["--dir", makeDir([], "case\u200b-")], "case\\u{200b}-");
  });

  it.each([
    ["ESC", "a\u001b[8m.md", "a\\u{1b}[8m.md"],
    ["tab", "a\tb.md", "a\\u{9}b.md"],
    ["newline", "a\nb.md", "a\\u{a}b.md"],
    ["a combining grapheme joiner", "feat-a\u034f.md", "feat-a\\u{34f}.md"],
    ["a line separator", "a\u2028b.md", "a\\u{2028}b.md"],
    ["a paragraph separator", "a\u2029b.md", "a\\u{2029}b.md"],
  ])("refuses a name with %s", async (_label, name, escaped) => {
    await expectRefused(["--dir", makeDir([name])], escaped);
  });

  it.each([
    ["an unknown flag", "--a\u001b[8m"],
    ["a missing directory", "--dir=absent\u001b[8m"],
  ])("escapes the error for %s", async (_label, arg) => {
    await expectRefused([arg], "\\u{1b}[8m");
  });

  it("shows in the dry run, word for word, the id, title and body that --apply sends", async () => {
    const dir = makeDir(["feat-x.md"]);
    payloads.length = 0;
    await runAsync(["--dir", dir, "--apply", "--project", "p1"]);
    const { stdout } = await runAsync(["--dir", dir]);
    const [{ id, title, body }] = payloads;

    expect(stdout).toContain(`id: ${id}\ntitle: ${title}\nbody:\n${body}\n\n--- SUMMARY ---`);
  });

  it("warns once per file that ends inside an open fence, in dry run and apply", async () => {
    const dir = makeDir(["closed.md"]);
    writeFileSync(join(dir, "open-lesson.md"), `${MIXED_SECTIONS_PROMPT}\n~~~\n`);
    writeFileSync(join(dir, "open-empty.md"), "```\n## Observations\n\nhidden\n");

    for (const mode of [[], ["--apply", "--project", "p1"]]) {
      const { status, stderr } = await runAsync(["--dir", dir, ...mode]);
      const warned = stderr.trim().split("\n").sort();

      expect(status).toBe(0);
      expect(warned).toHaveLength(2);
      expect(warned[0]).toContain(`Warning: ${join(dir, "open-empty.md")} ends inside`);
      expect(warned[1]).toContain(`Warning: ${join(dir, "open-lesson.md")} ends inside`);
    }
  });

  it("warns for each numbered round with no recognised verdict, in dry run and apply", async () => {
    const dir = makeDir([]);
    const file = join(dir, "feat-x.md");
    writeFileSync(
      file,
      "## Review log\n\n### Round 1\u034f\n\n- text\n\n### Round 2 — approved\n\n### Round 3\n\nVerdict: changes-requested\n" +
        "\n## Output review log\n\n### Round 4 — invented-title\n\nVerdict changes-requested\n"
    );
    writeFileSync(join(dir, "no-lesson.md"), "## Review log\n\n### Round 5\n\n- text\n");

    for (const mode of [[], ["--apply", "--project", "p1"]]) {
      const { status, stderr } = await runAsync(["--dir", dir, ...mode]);

      expect(status).toBe(0);
      expect(stderr.trim().split("\n").sort()).toEqual([
        `Warning: ${file} has no recognised verdict in "Output review log", round 4`,
        `Warning: ${file} has no recognised verdict in "Review log", round 1`,
        `Warning: ${join(dir, "no-lesson.md")} has no recognised verdict in "Review log", round 5`,
      ]);
      expect(stderr).not.toContain("invented-title");
    }
  });

  it("labels the section counts as files", async () => {
    const { stdout } = await runAsync(["--dir", makeDir(["feat-x.md"])]);

    expect(stdout).toContain("Files with observations  : 1\n");
    expect(stdout).toContain("Files with failure notes : 1\n");
  });

  it("accepts a clean name, and sends the trimmed token", async () => {
    requests.length = 0;
    const { status } = await runAsync(["--dir", makeDir(["feat-x.md"]), "--apply", "--project", "p1"]);

    expect(status).toBe(0);
    expect(requests).toEqual([{ id: "lesson-feat-x", authorization: "Bearer fake-token" }]);
  });
});

// ---------------------------------------------------------------------------
// postMemoryEntry / applyLessons — mocked fetch
// ---------------------------------------------------------------------------

const PAYLOAD = { id: "lesson-x", projectId: "p1", type: "learning" as const, title: "t", body: "b" };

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

    const errors1 = await applyLessons([lesson], "project-1", "https://api.test", "token");
    const errors2 = await applyLessons([lesson], "project-1", "https://api.test", "token");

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
        "https://api.test",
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

    const errors = await applyLessons([lesson], "project-1", "https://api.test", "token");

    expect(errors).toBe(1);
  });

  it.each([
    ["a server error body", 500, "fake-secret"],
    ["a 200 answer", 200, "fake-secret"],
  ])("reports only the status for %s", async (_name, status, body) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status })));

    await expect(postMemoryEntry(PAYLOAD, "https://api.test", "token")).rejects.toThrow(
      new RegExp(`^POST /memory failed: ${status}$`)
    );
  });

  it("reports only the error code of a rejected fetch", async () => {
    const failure = new TypeError("fake-secret", { cause: { code: "ECONNREFUSED" } });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(failure)));

    await expect(postMemoryEntry(PAYLOAD, "https://api.test", "token")).rejects.toThrow(
      /^POST \/memory failed: request not completed \(ECONNREFUSED\)$/
    );
  });
});

describe("postMemoryEntry: safe connection only (mocked fetch)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch() {
    const fetchMock = vi.fn(async (_url: URL) => new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    return fetchMock;
  }

  it.each([
    "http://roadboard.example",
    "http://localhost.example",
    "http://localhost@roadboard.example",
    "http://user:fake-pass@roadboard.example",
    "http://192.0.2.1",
    "ftp://localhost",
    "user:fake-pass@not a url",
  ])("sends nothing to %s and does not print it", async (apiUrl) => {
    const fetchMock = stubFetch();
    const error = await postMemoryEntry(PAYLOAD, apiUrl, "token").catch((err: Error) => err.message);

    expect(error).toBe("ROADBOARD_API_URL must use https, or http on localhost, 127.0.0.1 or [::1]");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    "https://roadboard.example",
    "http://localhost:3001",
    "http://127.0.0.1:3001",
    "http://[::1]:3001",
  ])("calls %s once", async (apiUrl) => {
    const fetchMock = stubFetch();

    await postMemoryEntry(PAYLOAD, apiUrl, "token");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0].href).toBe(`${apiUrl}/memory`);
  });
});

describe("postMemoryEntry (real fetch)", () => {
  it("does not print a password written in the URL", async () => {
    await expect(
      postMemoryEntry(PAYLOAD, "http://user:fake-pass@127.0.0.1:1", "token")
    ).rejects.toThrow(/^POST \/memory failed: request not completed$/);
  });

  it("does not follow a redirect to a page answering 200", async () => {
    const requests: string[] = [];
    const server = createServer((req, res) => {
      requests.push(req.url ?? "");
      res.writeHead(req.url === "/memory" ? 302 : 200, { Location: "/login" }).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    try {
      await expect(postMemoryEntry(PAYLOAD, `http://127.0.0.1:${port}`, "token")).rejects.toThrow(
        /^POST \/memory failed: 302$/
      );
      expect(requests).toEqual(["/memory"]);
    } finally {
      server.close();
    }
  });
});
