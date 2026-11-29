import {
  copyFile,
  mkdtemp,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { runYtDlp } from "./ytdlp.js";

export const DEFAULT_DIR = resolve("contents");
export const ORPHANS_DIR = "_orphans";

export function assertFolderSlug(folderSlug) {
  if (folderSlug === undefined || folderSlug === null || folderSlug === "") {
    return null;
  }
  if (typeof folderSlug !== "string") {
    throw new Error("folder_slug must be a string");
  }

  const segments = folderSlug.split(/[\\/]+/).filter(Boolean);
  if (isAbsolute(folderSlug) || segments.includes("..")) {
    throw new Error(
      `folder_slug must be a relative path inside contents_path: ${folderSlug}`,
    );
  }
  if (segments.length === 0) {
    throw new Error("folder_slug must not be empty");
  }
  if (segments[0] === ORPHANS_DIR) {
    throw new Error(`folder_slug must not be "${ORPHANS_DIR}" (reserved)`);
  }

  return segments.join("/");
}

export const slugify = (text) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

export const primaryTitle = (video) => {
  const title = video.title;
  if (typeof title === "string") return title;
  return title?.fr ?? title?.en ?? "";
};

export const titleForLang = (title, lang) => {
  if (typeof title === "string") return title;
  return title?.[lang] ?? title?.fr ?? title?.en ?? "";
};

export async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function findVtt(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const entry = entries.find(
    (item) => item.isFile && item.name.endsWith(".vtt"),
  );
  return entry ? join(dir, entry.name) : null;
}

export async function writeMarker(path, url) {
  await writeFile(path, `${url}\n${new Date().toISOString()}\n`);
}

export async function downloadVtt(url, lang, dest) {
  const tmp = await mkdtemp(join(tmpdir(), "yt-to-md-"));
  let failed = false;
  try {
    for (const mode of ["--write-subs", "--write-auto-subs"]) {
      const { success } = await runYtDlp(
        [
          "--skip-download",
          "--sleep-requests",
          "2",
          mode,
          "--sub-langs",
          `^${lang}$`,
          "--sub-format",
          "vtt",
          "-o",
          join(tmp, "sub.%(ext)s"),
          url,
        ],
        { allowFailure: true },
      );
      if (!success) failed = true;
      const vtt = await findVtt(tmp);
      if (vtt) {
        await copyFile(vtt, dest);
        return "downloaded";
      }
    }
    return failed ? "error" : "missing";
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

function assertTranscriptHtml(video) {
  if (
    video.transcript_html !== undefined &&
    video.transcript_html !== null &&
    (typeof video.transcript_html !== "object" ||
      Array.isArray(video.transcript_html))
  ) {
    throw new Error(
      "transcript_html must be an object mapping languages to HTTP(S) URLs",
    );
  }
}

function assertSpeakerNames(video) {
  if (video.speaker_names === undefined || video.speaker_names === null) {
    return;
  }
  if (
    typeof video.speaker_names !== "object" ||
    Array.isArray(video.speaker_names)
  ) {
    throw new Error(
      "speaker_names must be an object mapping initials to names",
    );
  }

  for (const [initial, name] of Object.entries(video.speaker_names)) {
    if (!/^[A-Za-z][A-Za-z0-9-]{0,3}$/.test(initial)) {
      throw new Error(
        `speaker_names key must be 1 to 4 letters: ${initial}`,
      );
    }
    if (typeof name !== "string" || !name.trim() || /[\r\n]/.test(name)) {
      throw new Error(`speaker_names.${initial} must be a non-empty name`);
    }
  }
}

function httpUrl(value, label) {
  let parsed;
  try {
    parsed = new URL(`${value ?? ""}`.trim());
  } catch {
    throw new Error(`${label} must be an HTTP(S) URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${label} must be an HTTP(S) URL`);
  }
  return parsed.href;
}

function normalizedSpeakerNames(video) {
  return Object.fromEntries(
    Object.entries(video.speaker_names ?? {}).map(([initial, name]) => [
      initial.toUpperCase(),
      name.trim(),
    ]),
  );
}

function transcriptSources(video) {
  if (
    video.transcript_pdf !== undefined &&
    video.transcript_pdf !== null &&
    (typeof video.transcript_pdf !== "object" ||
      Array.isArray(video.transcript_pdf))
  ) {
    throw new Error(
      "transcript_pdf must be an object mapping languages to PDF paths",
    );
  }
  assertTranscriptHtml(video);

  const sources = new Map();
  for (const [lang, on] of Object.entries(video.download_vtt ?? {})) {
    if (!on) continue;
    sources.set(lang, { downloadVtt: true, pdf: null, html: null });
  }
  for (const [lang, path] of Object.entries(video.transcript_pdf ?? {})) {
    if (path === undefined || path === null || path === false) continue;
    if (typeof path !== "string" || !path.trim()) {
      throw new Error(`transcript_pdf.${lang} must be a non-empty path`);
    }
    const current = sources.get(lang) ?? {
      downloadVtt: false,
      pdf: null,
      html: null,
    };
    sources.set(lang, { ...current, pdf: path.trim() });
  }
  for (const [lang, url] of Object.entries(video.transcript_html ?? {})) {
    if (url === undefined || url === null || url === false) continue;
    const href = httpUrl(url, `transcript_html.${lang}`);
    const current = sources.get(lang) ?? {
      downloadVtt: false,
      pdf: null,
      html: null,
    };
    sources.set(lang, { ...current, html: href });
  }

  for (const [lang, source] of sources) {
    if (source.pdf && source.html) {
      throw new Error(
        `transcript_pdf and transcript_html are both set for ${lang}; keep only one`,
      );
    }
  }

  return sources;
}

function wantsMarkdown(video, lang) {
  const marker = video.generate_markdown;
  if (marker === true) return true;
  if (marker && typeof marker === "object") return Boolean(marker[lang]);
  return false;
}

export function videoJobs(video, dir = DEFAULT_DIR, folderSlug = null) {
  if (
    video.dialogue !== undefined &&
    video.dialogue !== null &&
    typeof video.dialogue !== "boolean"
  ) {
    throw new Error("dialogue must be a boolean");
  }
  if (video.speakers !== undefined && !Array.isArray(video.speakers)) {
    throw new Error("speakers must be an array");
  }
  assertSpeakerNames(video);

  const folder = assertFolderSlug(folderSlug);
  const sources = transcriptSources(video);
  if (sources.size === 0 || !video.url) return [];

  const slug = slugify(primaryTitle(video));
  if (!slug) return [];

  const prefix = Number.isInteger(video.index) ? `${video.index}-` : "";
  const speakerNames = normalizedSpeakerNames(video);

  return [...sources].map(([lang, { downloadVtt, pdf, html }]) => {
    const name = `${prefix}${video.date}_${slug}.${lang}`;
    const base = folder ? join(dir, folder, name) : join(dir, name);
    return {
      url: video.url,
      lang,
      name,
      title: primaryTitle(video),
      titles: video.title,
      dialogue: video.dialogue,
      speakers: video.speakers,
      speakerNames,
      source: pdf ? "pdf" : html ? "html" : "vtt",
      pdf,
      html,
      downloadVtt,
      generate: wantsMarkdown(video, lang),
      base,
      vtt: `${base}.vtt`,
      marker: `${base}.vtt.missing`,
      labeled: `${base}.dialogue.md`,
    };
  });
}
