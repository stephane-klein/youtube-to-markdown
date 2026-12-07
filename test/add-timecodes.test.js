import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runAddTimecodes } from "../src/add-timecodes.js";

const VTT = [
  "WEBVTT",
  "",
  "00:00:00.000 --> 00:00:04.000",
  "Bonjour et bienvenue dans cette vidéo.",
  "",
  "00:00:04.000 --> 00:00:08.000",
  "Nous allons parler de la finance.",
  "",
].join("\n");

const MARKDOWN = [
  "---",
  "source_url: https://www.youtube.com/watch?v=abc",
  "---",
  "",
  "# Un titre",
  "",
  "Bonjour et bienvenue dans cette vidéo.",
  "",
  "Nous allons parler de la finance.",
  "",
].join("\n");

const DIALOGUE = [
  "---",
  "source_url: https://www.youtube.com/watch?v=abc",
  "likely_dialogue: true",
  "---",
  "",
  "# Un titre",
  "",
  "**Gilles :** Bonjour et bienvenue dans cette vidéo.",
  "",
  "**Marina :** Nous allons parler de la finance.",
  "",
].join("\n");

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "yt-to-md-timecodes-"));
  const base = join(dir, "2026-10-18_essai.fr");
  const vtt = `${base}.vtt`;
  const md = `${base}.md`;
  const dialogue = `${base}.dialogue.md`;
  await writeFile(vtt, VTT);
  await writeFile(md, MARKDOWN);
  await writeFile(dialogue, DIALOGUE);
  return { dir, base, vtt, md, dialogue };
}

test("runAddTimecodes updates the flat and dialogue files", async () => {
  const { dir, base, vtt, md, dialogue } = await fixture();
  try {
    await runAddTimecodes({
      dir,
      jobs: [{ base, vtt, source: "vtt" }],
    });

    const flat = await readFile(md, "utf8");
    const labeled = await readFile(dialogue, "utf8");
    assert.match(flat, /\[0:00\] Bonjour et bienvenue/);
    assert.match(flat, /\[0:04\] Nous allons parler/);
    assert.match(labeled, /\[0:00\] \*\*Gilles :\*\* Bonjour/);
    assert.match(labeled, /\[0:04\] \*\*Marina :\*\* Nous allons/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runAddTimecodes is idempotent", async () => {
  const { dir, base, vtt, md } = await fixture();
  try {
    const job = { base, vtt, source: "vtt" };
    await runAddTimecodes({ dir, jobs: [job] });
    const first = await readFile(md, "utf8");
    await runAddTimecodes({ dir, jobs: [job] });
    assert.equal(await readFile(md, "utf8"), first);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runAddTimecodes --dry-run leaves the files untouched", async () => {
  const { dir, base, vtt, md } = await fixture();
  try {
    await runAddTimecodes({
      dir,
      jobs: [{ base, vtt, source: "vtt" }],
      dryRun: true,
    });
    assert.equal(await readFile(md, "utf8"), MARKDOWN);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runAddTimecodes skips a PDF or HTML source", async () => {
  const { dir, base, vtt, md } = await fixture();
  try {
    await runAddTimecodes({
      dir,
      jobs: [{ base, vtt, source: "html" }],
    });
    assert.equal(await readFile(md, "utf8"), MARKDOWN);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runAddTimecodes skips a job without a transcript", async () => {
  const { dir, base, md } = await fixture();
  try {
    await runAddTimecodes({
      dir,
      jobs: [{ base, vtt: join(dir, "absent.vtt"), source: "vtt" }],
    });
    assert.equal(await readFile(md, "utf8"), MARKDOWN);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
