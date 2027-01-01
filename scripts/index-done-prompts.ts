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
 *   pnpm exec tsx scripts/index-done-prompts.ts                (dry run, default: prints every
 *                                                               lesson and the counts)
 *   pnpm exec tsx scripts/index-done-prompts.ts --apply --project <id>   (posts to /memory)
 *   pnpm exec tsx scripts/index-done-prompts.ts --file tasks/done/<f>.md --project <id> --apply
 *   pnpm exec tsx scripts/index-done-prompts.ts --dir <path>   (scan a different dir)
 *
 * The script does NOT filter sensitive data: read the dry run before --apply.
 * --apply reads the files again, so apply right after reading the dry run.
 * Ids do not include the project: the same file name in two projects of one
 * RoadBoard gives 409 for the second.
 *
 * Requires env vars (only read when --apply is passed; dry-run needs none):
 *   ROADBOARD_API_URL   base URL of the core-api  (e.g. http://localhost:3001);
 *                        https is required unless the API is on this machine
 *   ROADBOARD_API_TOKEN bearer token. Use a dedicated credential with the least
 *                        privileges, whose user is allowed `memory.write` on the
 *                        target project.
 *                        Keep it outside the repo, e.g. ~/.config/roadboard/*.env
 *                        with mode 0600. Never print it.
 */

import { createHash } from "crypto";
import { readdirSync, readFileSync, statSync } from "fs";
import { basename, join } from "path";
import { parseArgs } from "util";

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
 * Returns a same-length copy of `text` with the `hidden` characters (by default
 * `#`, so that headings quoted in a fence are not matched) blanked inside fenced
 * code blocks. A fence may open after list markers and a checkbox. Offsets and
 * line numbers are those of the original.
 */
function maskFences(text: string, hidden: RegExp = /#/g): string {
  let fence: string | null = null;

  return text
    .split("\n")
    .map((line) => {

      if (fence === null) {
        const opener = /^[ \t]*(?:(?:(?:[-*+]|\d+[.)])[ \t]+)+(?:\[[ xX]\][ \t]+)?)?(`{3,}(?=[^`]*$)|~{3,})/.exec(line);
        fence = opener ? opener[1] : null;

        return line;
      }

      const closer = /^[ \t]*(`+|~+)[ \t\r]*$/.exec(line);

      // Same character and at least as long as the opener.
      if (closer && closer[1].startsWith(fence)) {
        fence = null;
      }

      return line.replace(hidden, "_");
    })
    .join("\n");
}

/**
 * Extracts the raw text of every top-level `## <heading>` section (any case), each
 * stopping at the next `## ` heading or end of file, joined by a blank line.
 * Returns null when the heading is not present or has no text.
 */
export function extractSection(content: string, heading: string): string | null {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const headingRegex = new RegExp(`^## ${escaped}\\s*$`, "gmi");
  const masked = maskFences(content);
  const sections = [...masked.matchAll(headingRegex)].map((match) => {
    const start = match.index + match[0].length;
    const rest = masked.slice(start);
    const nextHeadingMatch = /^##\s/m.exec(rest);
    const end = nextHeadingMatch ? nextHeadingMatch.index : rest.length;

    return content.slice(start, start + end).trim();
  });

  return sections.filter(Boolean).join("\n\n") || null;
}

/**
 * Splits a `## Review log` / `## Output review log` section body into its
 * `### Round N` blocks (heading line through the next `### Round <number>`
 * heading; other `###` headings stay in the round).
 */
export function splitRounds(sectionBody: string): RoundBlock[] {
  const lines = sectionBody.split("\n");
  const maskedLines = maskFences(sectionBody).split("\n");
  const rounds: RoundBlock[] = [];
  let current: string[] | null = null;
  let currentHeading = "";

  for (const [i, line] of lines.entries()) {

    if (/^###\s+Round\s+\d+(?![\p{L}\p{N}])/iu.test(maskedLines[i])) {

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
 * The verdict of a round, or undefined. The first verdict word in the heading
 * (`approved` or `changes-requested`) decides (`### Round 1 — changes-requested`).
 * With none there (bare `### Round N` headings), the first verdict line of the
 * body outside fenced code blocks decides: `Verdict` and the word on one line,
 * separated by at least one mark such as `:`. Only heading marks, list markers
 * and emphasis may precede `Verdict`, so prose and `>` quotes are skipped by design.
 */
function roundVerdict(round: RoundBlock): string | undefined {
  // Whole word: no letter or digit touches it, directly or through `_`.
  const headingVerdict = /(?<![\p{L}\p{N}]_*)(approved|changes-requested)(?!_*[\p{L}\p{N}])/iu.exec(
    round.heading
  );
  const verdict =
    headingVerdict ??
    /^[ \t#*_+\-\d.)]*verdict[ \t]*[:*_`—–-][ \t:*_`—–-]*(approved|changes-requested)(?!_*[\p{L}\p{N}])/imu.exec(
      maskFences(round.block, /./g)
    );

  return verdict?.[1].toLowerCase();
}

export function isChangesRequestedRound(round: RoundBlock): boolean {
  return roundVerdict(round) === "changes-requested";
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

  // Do not keep the first half of a surrogate pair.
  const shortSlug = slug.slice(0, maxSlugLength).replace(/[\uD800-\uDBFF]$/, "");

  return `${prefix}${shortSlug}${suffix}`;
}

/**
 * Caps a body to MAX_BODY_LENGTH characters, appending a truncation marker
 * when the content was cut.
 */
export function capBody(body: string): string {

  if (body.length <= MAX_BODY_LENGTH) {
    return body;
  }

  const cut = body.slice(0, MAX_BODY_LENGTH - TRUNCATION_MARKER.length);

  // Do not keep the first half of a surrogate pair.
  return cut.replace(/[\uD800-\uDBFF]$/, "") + TRUNCATION_MARKER;
}

/**
 * Removes control and invisible format characters (except newline and tab),
 * which can hide text from the person reading the dry run.
 */
function cleanText(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, "");
}

/**
 * Parses one prompt file's content and extracts its lessons. Returns null
 * when the prompt carries none of `## Observations`, `## Failure note`, or a
 * changes-requested round in either review log.
 */
export function buildLesson(fileName: string, rawContent: string): Lesson | null {
  const slug = basename(fileName, ".md");
  const content = cleanText(rawContent);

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

  if (singleFile !== undefined) {
    return [singleFile];
  }

  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => join(dir, f));
}

/**
 * Writes every control, invisible or line separator character (newline and tab
 * included) as `\u{hex}`, so that a path or an argument cannot hide text on the terminal.
 */
function escapeHidden(text: string): string {
  const hidden = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

  return text.replace(hidden, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

function getConfig(): { apiUrl: string; apiToken: string } {
  const apiUrl = process.env["ROADBOARD_API_URL"];
  const apiToken = process.env["ROADBOARD_API_TOKEN"]?.trim();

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
 * `memory.write` grant on 401/403 so the caller can surface it and exit non-zero.
 */
export async function postMemoryEntry(
  payload: MemoryEntryPayload,
  apiUrl: string,
  apiToken: string
): Promise<void> {
  const target = `${apiUrl}/memory`;
  const url = URL.canParse(target) ? new URL(target) : null;
  const isLocalHttp =
    url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

  // The token and the texts must not travel in clear. Never print the URL: it can hold a password.
  if (!url || (url.protocol !== "https:" && !isLocalHttp)) {
    throw new Error("ROADBOARD_API_URL must use https, or http on localhost, 127.0.0.1 or [::1]");
  }

  let res: Response;

  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      redirect: "manual",
    });
  } catch (err) {
    // The original message can carry the token or a password from the URL.
    const code = (err as { cause?: { code?: string } }).cause?.code;
    throw new Error(`POST /memory failed: request not completed${code ? ` (${code})` : ""}`);
  }

  if (res.status === 401 || res.status === 403) {
    throw new Error(
      `POST /memory failed: ${res.status} — the token is invalid or its user lacks the "memory.write" grant on the project`
    );
  }

  // Never print the response body: the script does not control it.
  if (res.status !== 201) {
    throw new Error(`POST /memory failed: ${res.status}`);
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

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      apply: { type: "boolean" },
      "dry-run": { type: "boolean" },
      dir: { type: "string" },
      file: { type: "string" },
      project: { type: "string" },
    },
  });

  if (values.apply && values["dry-run"]) {
    throw new Error("--apply and --dry-run cannot be used together");
  }

  const isApply = values.apply === true;
  const dir = values.dir ?? "tasks/done";
  const singleFile = values.file;
  const projectId = values.project;

  if (isApply && !projectId) {
    throw new Error("--project=<id> is required with --apply");
  }

  const files = listPromptFiles(dir, singleFile);

  // A hidden character in a name can hide output and tell two ids apart invisibly:
  // refuse the whole run before anything is printed or posted.
  for (const path of [singleFile ?? dir, ...files]) {

    if (escapeHidden(path) !== path) {
      throw new Error(`hidden character in path, rename it: ${escapeHidden(path)}`);
    }
  }

  console.log(`\n=== index-done-prompts [${isApply ? "APPLY" : "DRY-RUN"}] ===`);
  console.log(`Source: ${singleFile ?? dir}\n`);

  const lessons: Lesson[] = [];

  for (const file of files) {

    if (statSync(file).isDirectory()) {
      continue;
    }

    const content = readFileSync(file, "utf-8");
    const cleaned = cleanText(content);

    // A line added at the end is masked only if a fence is still open there.
    if (maskFences(`${cleaned}\n#`).endsWith("_")) {
      console.warn(`Warning: ${file} ends inside an open code fence, later sections may be lost`);
    }

    // A round with no recognised verdict is not a lesson: say so.
    for (const log of ["Review log", "Output review log"]) {

      for (const round of splitRounds(extractSection(cleaned, log) ?? "")) {

        if (roundVerdict(round) === undefined) {
          // The number only: the rest of the heading is file content, kept out of logs.
          const number = /\d+/.exec(round.heading)![0];
          console.warn(`Warning: ${file} has no recognised verdict in "${log}", round ${number}`);
        }
      }
    }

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

  if (!isApply) {

    for (const lesson of lessons) {
      console.log(`--- LESSON ${lesson.fileName} ---`);
      console.log(`id: ${lesson.id}`);
      console.log(`title: ${lesson.title}`);
      console.log(`body:\n${lesson.body}\n`);
    }
  }

  console.log("--- SUMMARY ---");
  console.log(`  Files scanned            : ${files.length}`);
  console.log(`  Files with lessons       : ${lessons.length}`);
  console.log(`  Files with observations  : ${sectionTotals.observations}`);
  console.log(`  Files with failure notes : ${sectionTotals.failureNote}`);
  console.log(`  Review log rounds (changes-requested)        : ${sectionTotals.reviewLogRounds}`);
  console.log(`  Output review log rounds (changes-requested) : ${sectionTotals.outputReviewLogRounds}`);
  console.log(`  Total body bytes         : ${totalBytes}`);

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
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${escapeHidden(message.replace(/\s*\n\s*/g, " "))}`);
    process.exit(1);
  });
}
