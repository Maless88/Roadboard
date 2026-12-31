#!/usr/bin/env tsx
/**
 * index-done-prompts.ts
 *
 * Extracts hard-won lessons (`## Observations`, `## Failure note`, and
 * `changes-requested` rounds of `## Review log` / `## Output review log`)
 * from prompts in `tasks/done/*.md` and turns them into RoadBoard
 * `memory_entries` (type `learning`) so the Architect can retrieve similar
 * past pitfalls while drafting a new prompt.
 *
 * Usage:
 *   tsx scripts/index-done-prompts.ts --dry-run                (default, prints counts)
 *   tsx scripts/index-done-prompts.ts --apply --project <id>   (posts to /memory)
 *   tsx scripts/index-done-prompts.ts --file tasks/done/<f>.md --project <id> --apply
 *   tsx scripts/index-done-prompts.ts --dir <path>             (scan a different dir)
 *
 * Requires env vars (only read when --apply is passed; dry-run needs none):
 *   ROADBOARD_API_URL   base URL of the core-api  (e.g. http://localhost:3001)
 *   ROADBOARD_API_TOKEN bearer token with the `memory.write` grant on the
 *                        target project. This is NOT the same token used by
 *                        rename-active-tasks.ts (task:write) nor the
 *                        read-only workflow token (project.read + dashboard.read).
 *                        Keep it outside the repo, e.g. ~/.config/roadboard/*.env
 *                        with mode 0600. Never print it.
 */

import { createHash } from "crypto";
import { readdirSync, readFileSync, statSync } from "fs";
import { basename, join } from "path";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface RoundBlock {
  heading: string;
  block: string;
}

interface Lesson {
  fileName: string;
  slug: string;
  id: string;
  title: string;
  body: string;
  sectionCounts: {
    observations: number;
    failureNote: number;
    reviewLogRounds: number;
    outputReviewLogRounds: number;
  };
}

interface MemoryEntryPayload {
  id: string;
  projectId: string;
  type: "learning";
  title: string;
  body: string;
}

const MAX_BODY_LENGTH = 4000;
const TRUNCATION_MARKER = "\n\n[...truncated]";
const MAX_ID_LENGTH = 64;

// ---------------------------------------------------------------------------
// Frontmatter / section parsing
// ---------------------------------------------------------------------------

/**
 * Strips a leading YAML frontmatter block (`---\n...\n---\n`) from a prompt's
 * content, returning the frontmatter-free body starting at the title line.
 */
export function stripFrontmatter(content: string): string {

  if (!content.startsWith("---")) {
    return content;
  }

  const closingIndex = content.indexOf("\n---", 3);

  if (closingIndex === -1) {
    return content;
  }

  const afterClosing = content.indexOf("\n", closingIndex + 4);

  return afterClosing === -1 ? "" : content.slice(afterClosing + 1);
}

/**
 * Extracts the prompt's title from its frontmatter-free `# ...` heading line.
 * Returns null when no title line is found.
 */
export function extractTitleLine(content: string): string | null {
  const body = stripFrontmatter(content);
  const match = /^#\s+(.+)$/m.exec(body);

  return match ? match[1].trim() : null;
}

/**
 * Extracts the raw text of a top-level `## <heading>` section, stopping at
 * the next `## ` heading or end of file. Returns null when the heading is
 * not present.
 */
export function extractSection(content: string, heading: string): string | null {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const headingRegex = new RegExp(`^## ${escaped}\\s*$`, "m");
  const match = headingRegex.exec(content);

  if (!match) {
    return null;
  }

  const start = match.index + match[0].length;
  const rest = content.slice(start);
  const nextHeadingMatch = /^##\s/m.exec(rest);
  const end = nextHeadingMatch ? nextHeadingMatch.index : rest.length;
  const section = rest.slice(0, end).trim();

  return section.length > 0 ? section : null;
}

/**
 * Splits a `## Review log` / `## Output review log` section body into its
 * `### Round N` blocks (heading line through the next `###`/`##` heading).
 */
export function splitRounds(sectionBody: string): RoundBlock[] {
  const lines = sectionBody.split("\n");
  const rounds: RoundBlock[] = [];
  let current: string[] | null = null;
  let currentHeading = "";

  for (const line of lines) {

    if (/^###\s/.test(line)) {

      if (current) {
        rounds.push({ heading: currentHeading, block: current.join("\n").trim() });
      }

      currentHeading = line;
      current = [line];
    } else if (current) {
      current.push(line);
    }
  }

  if (current) {
    rounds.push({ heading: currentHeading, block: current.join("\n").trim() });
  }

  return rounds;
}

/**
 * A round counts as changes-requested when either its heading line contains
 * "changes-requested", or its body carries a verdict line matching
 * `/verdict\W*:?\W*changes-requested/i` (real prompts use both forms: a bare
 * `### Round N` heading followed by a body line `Verdict: changes-requested.`,
 * and a heading like `### Round 1 — changes-requested`). Rounds that are
 * approved, or only mention "changes-requested" in prose (e.g. "resolved the
 * changes-requested of round 1"), are skipped by design — the stricter
 * verdict-line regex avoids false positives from that kind of back-reference.
 */
export function isChangesRequestedRound(round: RoundBlock): boolean {

  if (/changes-requested/i.test(round.heading)) {
    return true;
  }

  return /verdict\W*:?\W*changes-requested/i.test(round.block);
}

// ---------------------------------------------------------------------------
// Lesson extraction
// ---------------------------------------------------------------------------

/**
 * Builds the deterministic memory entry id `lesson-<slug>`, truncating the
 * slug and appending an 8-char hash of the full file name when the id would
 * exceed 64 characters.
 */
export function buildLessonId(slug: string): string {
  const prefix = "lesson-";
  const candidate = `${prefix}${slug}`;

  if (candidate.length <= MAX_ID_LENGTH) {
    return candidate;
  }

  const hash = createHash("sha256").update(slug).digest("hex").slice(0, 8);
  const suffix = `-${hash}`;
  const maxSlugLength = MAX_ID_LENGTH - prefix.length - suffix.length;

  return `${prefix}${slug.slice(0, maxSlugLength)}${suffix}`;
}

/**
 * Caps a body to MAX_BODY_LENGTH characters, appending a truncation marker
 * when the content was cut.
 */
export function capBody(body: string): string {

  if (body.length <= MAX_BODY_LENGTH) {
    return body;
  }

  return body.slice(0, MAX_BODY_LENGTH - TRUNCATION_MARKER.length) + TRUNCATION_MARKER;
}

/**
 * Parses one prompt file's content and extracts its lessons. Returns null
 * when the prompt carries none of `## Observations`, `## Failure note`, or a
 * changes-requested round in either review log.
 */
export function buildLesson(fileName: string, content: string): Lesson | null {
  const slug = basename(fileName, ".md");

  const observations = extractSection(content, "Observations");
  const failureNote = extractSection(content, "Failure note");

  const reviewLogSection = extractSection(content, "Review log");
  const reviewLogRounds = reviewLogSection
    ? splitRounds(reviewLogSection).filter(isChangesRequestedRound)
    : [];

  const outputReviewLogSection = extractSection(content, "Output review log");
  const outputReviewLogRounds = outputReviewLogSection
    ? splitRounds(outputReviewLogSection).filter(isChangesRequestedRound)
    : [];

  const hasLessons =
    observations !== null ||
    failureNote !== null ||
    reviewLogRounds.length > 0 ||
    outputReviewLogRounds.length > 0;

  if (!hasLessons) {
    return null;
  }

  const parts: string[] = [];

  if (observations) {
    parts.push(`## Observations\n\n${observations}`);
  }

  if (failureNote) {
    parts.push(`## Failure note\n\n${failureNote}`);
  }

  if (reviewLogRounds.length > 0) {
    parts.push(
      `## Review log (changes-requested)\n\n${reviewLogRounds.map((r) => r.block).join("\n\n")}`
    );
  }

  if (outputReviewLogRounds.length > 0) {
    parts.push(
      `## Output review log (changes-requested)\n\n${outputReviewLogRounds.map((r) => r.block).join("\n\n")}`
    );
  }

  const body = capBody(parts.join("\n\n"));

  return {
    fileName,
    slug,
    id: buildLessonId(slug),
    title: `Lessons — ${slug}`,
    body,
    sectionCounts: {
      observations: observations ? 1 : 0,
      failureNote: failureNote ? 1 : 0,
      reviewLogRounds: reviewLogRounds.length,
      outputReviewLogRounds: outputReviewLogRounds.length,
    },
  };
}

// ---------------------------------------------------------------------------
// Directory scanning
// ---------------------------------------------------------------------------

/**
 * Lists the `.md` prompt files to scan: either the single `--file` path, or
 * every `*.md` in `--dir` (default `tasks/done`).
 */
export function listPromptFiles(dir: string, singleFile?: string): string[] {

  if (singleFile) {
    return [singleFile];
  }

  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => join(dir, f));
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

function getConfig(): { apiUrl: string; apiToken: string } {
  const apiUrl = process.env["ROADBOARD_API_URL"];
  const apiToken = process.env["ROADBOARD_API_TOKEN"];

  if (!apiUrl) {
    throw new Error("ROADBOARD_API_URL env var is required");
  }

  if (!apiToken) {
    throw new Error("ROADBOARD_API_TOKEN env var is required");
  }

  return { apiUrl, apiToken };
}

/**
 * Posts one lesson as a `memory_entries` upsert. Throws a message naming the
 * missing grant on 401/403 so the caller can surface it and exit non-zero.
 */
export async function postMemoryEntry(
  payload: MemoryEntryPayload,
  apiUrl: string,
  apiToken: string
): Promise<void> {
  const res = await fetch(`${apiUrl}/memory`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (res.status === 401 || res.status === 403) {
    throw new Error(
      `POST /memory failed: ${res.status} — token is missing the required grant "memory.write"`
    );
  }

  if (!res.ok) {
    throw new Error(`POST /memory failed: ${res.status} ${await res.text()}`);
  }
}

/**
 * Applies (upserts) every lesson via POST /memory. Returns the number of
 * errors instead of calling process.exit, so it stays unit-testable.
 */
export async function applyLessons(
  lessons: Lesson[],
  projectId: string,
  apiUrl: string,
  apiToken: string
): Promise<number> {
  let errors = 0;

  for (const lesson of lessons) {
    const payload: MemoryEntryPayload = {
      id: lesson.id,
      projectId,
      type: "learning",
      title: lesson.title,
      body: lesson.body,
    };

    try {
      await postMemoryEntry(payload, apiUrl, apiToken);
      console.log(`  [OK] ${lesson.id} (${lesson.fileName})`);
    } catch (err) {
      errors += 1;
      console.error(`  [ERR] ${lesson.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return errors;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/**
 * Reads the value of a `--flag <value>` or `--flag=<value>` CLI argument.
 */
export function readArgValue(args: string[], flag: string): string | undefined {
  const eqPrefix = `${flag}=`;
  const eqMatch = args.find((a) => a.startsWith(eqPrefix));

  if (eqMatch) {
    return eqMatch.slice(eqPrefix.length);
  }

  const index = args.indexOf(flag);

  return index !== -1 ? args[index + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const isApply = args.includes("--apply");
  const dir = readArgValue(args, "--dir") ?? "tasks/done";
  const singleFile = readArgValue(args, "--file");
  const projectId = readArgValue(args, "--project");

  console.log(`\n=== index-done-prompts [${isApply ? "APPLY" : "DRY-RUN"}] ===`);
  console.log(`Source: ${singleFile ?? dir}\n`);

  if (isApply && !projectId) {
    console.error("Error: --project=<id> is required with --apply");
    process.exit(1);
  }

  const files = listPromptFiles(dir, singleFile);
  const lessons: Lesson[] = [];

  for (const file of files) {

    if (statSync(file).isDirectory()) {
      continue;
    }

    const content = readFileSync(file, "utf-8");
    const lesson = buildLesson(file, content);

    if (lesson) {
      lessons.push(lesson);
    }
  }

  const totalBytes = lessons.reduce((sum, l) => sum + Buffer.byteLength(l.body, "utf-8"), 0);
  const sectionTotals = lessons.reduce(
    (acc, l) => ({
      observations: acc.observations + l.sectionCounts.observations,
      failureNote: acc.failureNote + l.sectionCounts.failureNote,
      reviewLogRounds: acc.reviewLogRounds + l.sectionCounts.reviewLogRounds,
      outputReviewLogRounds: acc.outputReviewLogRounds + l.sectionCounts.outputReviewLogRounds,
    }),
    { observations: 0, failureNote: 0, reviewLogRounds: 0, outputReviewLogRounds: 0 }
  );

  console.log("--- SUMMARY ---");
  console.log(`  Files scanned      : ${files.length}`);
  console.log(`  Files with lessons : ${lessons.length}`);
  console.log(`  Observations       : ${sectionTotals.observations}`);
  console.log(`  Failure notes      : ${sectionTotals.failureNote}`);
  console.log(`  Review log rounds (changes-requested)        : ${sectionTotals.reviewLogRounds}`);
  console.log(`  Output review log rounds (changes-requested) : ${sectionTotals.outputReviewLogRounds}`);
  console.log(`  Total body bytes   : ${totalBytes}`);

  if (!isApply) {
    console.log("\n(dry-run: no network calls made)");
    return;
  }

  console.log("\n--- APPLYING ---");

  const { apiUrl, apiToken } = getConfig();
  const errors = await applyLessons(lessons, projectId as string, apiUrl, apiToken);

  if (errors > 0) {
    process.exit(1);
  }
}

// Run main only when invoked directly (not when imported for testing)
const isMain =
  process.argv[1]?.endsWith("index-done-prompts.ts") ||
  process.argv[1]?.endsWith("index-done-prompts.js");

if (isMain) {
  main().catch((err: unknown) => {
    console.error("Fatal:", err);
    process.exit(1);
  });
}
