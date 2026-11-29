import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";

const FETCH_TIMEOUT_MS = 30_000;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const DEFAULT_RETRY_DELAYS_MS = [1000, 3000];
const USER_AGENT =
  "youtube-to-markdown (+https://github.com/stephane-klein/youtube-feed-to-markdown)";

const MEDIA_TOKEN = /^@@YTMD-MEDIA-(\d+)@@$/;
const MEDIA_TOKEN_ANY = /@@YTMD-MEDIA-\d+@@/g;

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "svg",
]);

const CONTENT_TYPE_EXTENSIONS = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/jpg", "jpg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/avif", "avif"],
  ["image/svg+xml", "svg"],
]);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function mediaToken(index) {
  return `@@YTMD-MEDIA-${index}@@`;
}

export function isMediaToken(text) {
  return MEDIA_TOKEN.test(`${text ?? ""}`.trim());
}

export function stripMediaTokens(text) {
  return `${text ?? ""}`
    .replace(MEDIA_TOKEN_ANY, "")
    .replace(/\n[ \t]+\n/g, "\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isRetryableStatus(status) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function normalizedHttpUrl(value) {
  try {
    const parsed = new URL(`${value ?? ""}`.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function assertHttpUrl(value, label = "url") {
  const href = normalizedHttpUrl(value);
  if (!href) throw new Error(`${label} must be an HTTP(S) URL`);
  return href;
}

function decodeBody(buffer, contentType = "") {
  const match = /charset=([^;]+)/i.exec(contentType);
  const charset = match?.[1]?.trim().replace(/^["']|["']$/g, "") || "utf-8";
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return new TextDecoder("utf-8").decode(buffer);
  }
}

async function fetchWithRetry(
  url,
  {
    fetchImpl = fetch,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    timeoutMs = FETCH_TIMEOUT_MS,
    headers = {},
    kind = "resource",
  } = {},
) {
  let lastError;
  const attempts = retryDelaysMs.length + 1;
  let made = 0;

  for (let attempt = 0; attempt < attempts; attempt++) {
    made++;
    try {
      const response = await fetchImpl(url, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { "user-agent": USER_AGENT, ...headers },
        redirect: "follow",
      });
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.status = response.status;
        error.retryable = isRetryableStatus(response.status);
        throw error;
      }
      return response;
    } catch (error) {
      lastError = error;
      const retryable = error.retryable !== false;
      if (!retryable || attempt + 1 >= attempts) break;
      await delay(retryDelaysMs[attempt]);
    }
  }

  const tried = Math.max(1, made);
  const suffix = tried > 1 ? ` after ${tried} attempt(s)` : "";
  throw new Error(
    `cannot fetch ${kind} ${url}: ${lastError?.message ?? "unknown error"}${suffix}`,
  );
}

export async function fetchHtml(
  url,
  {
    fetchImpl = fetch,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    timeoutMs = FETCH_TIMEOUT_MS,
  } = {},
) {
  const href = assertHttpUrl(url, "transcript_html");
  const response = await fetchWithRetry(href, {
    fetchImpl,
    retryDelaysMs,
    timeoutMs,
    headers: {
      accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
    },
    kind: "transcript HTML",
  });

  const contentType = response.headers?.get?.("content-type") ?? "";
  const buffer = new Uint8Array(await response.arrayBuffer());
  const html = decodeBody(buffer, contentType);
  if (!html.trim()) {
    throw new Error(`transcript HTML page is empty: ${href}`);
  }
  return html;
}

function comparable(text) {
  return `${text ?? ""}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function sameTitle(left, right) {
  const a = comparable(left);
  const b = comparable(right);
  if (!a || !b || a.length < 10 || b.length < 10) return false;
  return a === b || a.startsWith(b) || b.startsWith(a);
}

function resolveUrl(value, base) {
  if (!value) return "";
  try {
    return new URL(value, base).href;
  } catch {
    return value;
  }
}

function parseYouTube(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  const host = url.hostname.replace(/^www\./, "").replace(/^m\./, "");
  if (
    host !== "youtube.com" &&
    host !== "youtube-nocookie.com" &&
    host !== "youtu.be"
  ) {
    return null;
  }

  let id = null;
  if (host === "youtu.be") {
    id = url.pathname.split("/").filter(Boolean)[0] ?? null;
  } else if (url.pathname === "/watch") {
    id = url.searchParams.get("v");
  } else {
    const match = /\/(?:embed|shorts|live|v)\/([^/?#]+)/.exec(url.pathname);
    if (match) id = match[1];
  }

  if (!id || !/^[A-Za-z0-9_-]{6,20}$/.test(id)) return null;

  const start = parseStart(
    url.searchParams.get("start") ?? url.searchParams.get("t"),
  );

  return {
    id,
    start,
    watchUrl: `https://www.youtube.com/watch?v=${id}`,
  };
}

export function parseStart(value) {
  if (value === undefined || value === null || value === "") return null;
  const text = `${value}`.trim();
  if (/^\d+$/.test(text)) return Number(text);

  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(text);
  if (!match) return null;
  const [, hours, minutes, seconds] = match;
  if (!hours && !minutes && !seconds) return null;
  return (
    Number(hours ?? 0) * 3600 +
    Number(minutes ?? 0) * 60 +
    Number(seconds ?? 0)
  );
}

export function formatTimestamp(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return "";
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const rest = value % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  }
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

function mediaVideo(element, pageUrl) {
  const source =
    element.getAttribute("data-embed-src") ||
    element.getAttribute("src") ||
    element.querySelector?.("source[src]")?.getAttribute("src") ||
    "";

  const absolute = resolveUrl(source.trim(), pageUrl);
  if (!absolute) return null;

  const youtube = parseYouTube(absolute);
  if (youtube) {
    return {
      kind: "youtube",
      url: youtube.watchUrl,
      start: youtube.start,
    };
  }

  return {
    kind: element.nodeName === "VIDEO" ? "video" : "embed",
    url: absolute,
  };
}

function mediaImage(element, pageUrl, figcaption) {
  const source = element.getAttribute("src") ?? "";
  if (!source || /^(data:|about:blank|javascript:)/i.test(source)) return null;

  const url = resolveUrl(source, pageUrl);
  if (!url) return null;

  const alt = (
    element.getAttribute("alt") ||
    figcaption?.textContent ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim();

  return { kind: "image", url, alt };
}

function replaceWithBlock(node, token) {
  const paragraph = node.ownerDocument.createElement("p");
  paragraph.textContent = token;
  node.replaceWith(paragraph);
}

function replaceInline(node, token) {
  node.replaceWith(node.ownerDocument.createTextNode(token));
}

function collectMedia(contentDoc, pageUrl) {
  const media = [];
  const imageIndexByUrl = new Map();
  const candidates = [...contentDoc.querySelectorAll("figure, iframe, video, img")]
    .filter((element) => {
      const figure = element.closest?.("figure");
      return !figure || figure === element;
    });

  let index = 0;
  for (const element of candidates) {
    if (!contentDoc.contains(element)) continue;

    if (element.nodeName === "FIGURE") {
      const video = element.querySelector("iframe, video");
      const image = element.querySelector("img");
      if (video) {
        const entry = mediaVideo(video, pageUrl);
        if (entry) {
          index++;
          entry.token = mediaToken(index);
          media.push(entry);
          replaceWithBlock(element, entry.token);
          continue;
        }
      }
      if (image) {
        const entry = mediaImage(
          image,
          pageUrl,
          element.querySelector("figcaption"),
        );
        if (entry) {
          index++;
          entry.token = mediaToken(index);
          entry.imageIndex =
            imageIndexByUrl.get(entry.url) ?? imageIndexByUrl.size + 1;
          imageIndexByUrl.set(entry.url, entry.imageIndex);
          media.push(entry);
          replaceWithBlock(element, entry.token);
        }
      }
      continue;
    }

    if (element.nodeName === "IFRAME" || element.nodeName === "VIDEO") {
      const entry = mediaVideo(element, pageUrl);
      if (entry) {
        index++;
        entry.token = mediaToken(index);
        media.push(entry);
        replaceInline(element, entry.token);
      }
      continue;
    }

    if (element.nodeName === "IMG") {
      const entry = mediaImage(element, pageUrl);
      if (entry) {
        index++;
        entry.token = mediaToken(index);
        entry.imageIndex =
          imageIndexByUrl.get(entry.url) ?? imageIndexByUrl.size + 1;
        imageIndexByUrl.set(entry.url, entry.imageIndex);
        media.push(entry);
        replaceInline(element, entry.token);
      }
    }
  }

  return media;
}

function resolveDocumentUrls(contentDoc, pageUrl) {
  for (const image of contentDoc.querySelectorAll("img")) {
    const source = image.getAttribute("src") ?? "";
    const lazy =
      image.getAttribute("data-src") ||
      image.getAttribute("data-lazy-src") ||
      image.getAttribute("data-original");
    if ((!source || /^(data:|about:blank)/i.test(source)) && lazy) {
      image.setAttribute("src", resolveUrl(lazy, pageUrl));
    } else if (source) {
      image.setAttribute("src", resolveUrl(source, pageUrl));
    }
  }

  for (const source of contentDoc.querySelectorAll("source[src]")) {
    source.setAttribute("src", resolveUrl(source.getAttribute("src"), pageUrl));
  }

  for (const iframe of contentDoc.querySelectorAll("iframe")) {
    const source =
      iframe.getAttribute("data-embed-src") || iframe.getAttribute("src");
    if (source) {
      iframe.setAttribute("data-embed-src", resolveUrl(source, pageUrl));
    }
  }

  for (const link of contentDoc.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href");
    if (!href || href.startsWith("#")) continue;
    link.setAttribute("href", resolveUrl(href, pageUrl));
  }
}

function createTurndown() {
  const service = new TurndownService({
    headingStyle: "atx",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
  });

  service.addRule("heading", {
    filter: ["h1", "h2", "h3", "h4", "h5", "h6"],
    replacement: (_content, node) => {
      const level = Math.max(2, Number(node.nodeName.charAt(1)));
      const text = `${node.textContent ?? ""}`.replace(/\s+/g, " ").trim();
      return text ? `\n\n${"#".repeat(level)} ${text}\n\n` : "";
    },
  });

  return service;
}

export function extractHtmlArticle(html, { url = "", title = "" } = {}) {
  if (!`${html ?? ""}`.trim()) {
    throw new Error("cannot extract the article from an empty HTML page");
  }

  const pageUrl = url ? assertHttpUrl(url, "transcript_html") : "";
  const { document } = parseHTML(html);
  const baseHref = document.querySelector("base[href]")?.getAttribute("href");
  const contentBase = baseHref ? resolveUrl(baseHref, pageUrl) : pageUrl;
  const article = new Readability(document, { charThreshold: 500 }).parse();

  if (!article?.content || `${article.textContent ?? ""}`.trim().length < 200) {
    throw new Error(
      `cannot extract the article from ${pageUrl || "the HTML page"}`,
    );
  }

  const { document: contentDoc } = parseHTML(article.content);
  resolveDocumentUrls(contentDoc, contentBase);

  const firstHeading = contentDoc.querySelector("h1");
  if (
    firstHeading &&
    (sameTitle(firstHeading.textContent, article.title) ||
      sameTitle(firstHeading.textContent, title))
  ) {
    firstHeading.remove();
  }

  const media = collectMedia(contentDoc, contentBase);
  const markdown = createTurndown()
    .turndown(contentDoc.toString())
    .replace(/\r\n?/g, "\n")
    .replace(/^(?:\\_|_){3,}\s*$/gm, "")
    .replace(/\\([\[\]])/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!markdown) {
    throw new Error(
      `cannot extract the article from ${pageUrl || "the HTML page"}`,
    );
  }

  return {
    markdown,
    media,
    pageTitle: article.title ?? "",
    byline: article.byline ?? "",
    siteName: article.siteName ?? "",
    language: article.lang ?? "",
  };
}

function imageExtension(url, contentType = "") {
  const fromType = CONTENT_TYPE_EXTENSIONS.get(
    `${contentType}`.split(";")[0].trim().toLowerCase(),
  );
  if (fromType) return fromType;

  const extension = extname(new URL(url).pathname).slice(1).toLowerCase();
  if (IMAGE_EXTENSIONS.has(extension)) {
    return extension === "jpeg" ? "jpg" : extension;
  }
  return "bin";
}

async function readImageFiles(dir) {
  const entries = await readdir(dir).catch(() => []);
  const files = new Map();
  for (const name of entries) {
    const match = /^image-(\d+)\.([a-z0-9]+)$/i.exec(name);
    if (match) files.set(Number(match[1]), name);
  }
  return files;
}

async function downloadImage(
  entry,
  {
    dir,
    fetchImpl = fetch,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    timeoutMs = FETCH_TIMEOUT_MS,
  },
) {
  const response = await fetchWithRetry(entry.url, {
    fetchImpl,
    retryDelaysMs,
    timeoutMs,
    headers: {
      accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8",
    },
    kind: "image",
  });

  const contentType = response.headers?.get?.("content-type") ?? "";
  if (/^(text\/|application\/json)/i.test(contentType)) {
    throw new Error(
      `cannot download image ${entry.url}: server returned ${contentType}`,
    );
  }

  const length = Number(response.headers?.get?.("content-length") ?? 0);
  if (length > MAX_IMAGE_BYTES) {
    throw new Error(
      `cannot download image ${entry.url}: file is larger than ${MAX_IMAGE_BYTES} bytes`,
    );
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > MAX_IMAGE_BYTES) {
    throw new Error(
      `cannot download image ${entry.url}: file is larger than ${MAX_IMAGE_BYTES} bytes`,
    );
  }

  const extension = imageExtension(entry.url, contentType);
  const fileName = `image-${entry.imageIndex}.${extension}`;
  const target = join(dir, fileName);
  const temporary = `${target}.part`;

  await writeFile(temporary, buffer);
  await rename(temporary, target);
  return fileName;
}

export async function downloadImages(
  media,
  {
    dir,
    fetchImpl = fetch,
    overwrite = false,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    timeoutMs = FETCH_TIMEOUT_MS,
  } = {},
) {
  await mkdir(dir, { recursive: true });
  const files = new Map();
  const existing = await readImageFiles(dir);
  const images = new Map();

  for (const entry of media) {
    if (entry.kind !== "image") continue;
    images.set(entry.imageIndex, entry);
  }

  for (const [imageIndex, entry] of [...images].sort(
    (left, right) => left[0] - right[0],
  )) {
    if (!overwrite && existing.has(imageIndex)) {
      files.set(entry.url, existing.get(imageIndex));
      continue;
    }

    if (overwrite) {
      for (const [index, name] of existing) {
        if (index === imageIndex) await rm(join(dir, name), { force: true });
      }
    }

    const fileName = await downloadImage(entry, {
      dir,
      fetchImpl,
      retryDelaysMs,
      timeoutMs,
    });
    files.set(entry.url, fileName);
  }

  return files;
}

export async function existingImages(media, dir) {
  const existing = await readImageFiles(dir);
  const files = new Map();

  for (const entry of media) {
    if (entry.kind !== "image") continue;
    if (files.has(entry.url)) continue;
    const fileName = existing.get(entry.imageIndex);
    if (!fileName) {
      throw new Error(
        `image ${entry.imageIndex} is missing in ${dir}; run generate-markdown again to download it`,
      );
    }
    files.set(entry.url, fileName);
  }

  return files;
}

export async function prepareHtmlSource(
  job,
  {
    fetchImpl = fetch,
    overwrite = false,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    timeoutMs = FETCH_TIMEOUT_MS,
    onProgress,
  } = {},
) {
  const pageFile = join(job.rawDir, "page.html");
  const urlFile = join(job.rawDir, "page.url");
  const cachedHtml = await readFile(pageFile, "utf8").catch(() => null);
  const cachedUrl = await readFile(urlFile, "utf8").catch(() => null);
  const cacheMatches =
    !overwrite &&
    cachedHtml !== null &&
    normalizedHttpUrl(cachedUrl) === job.html;

  let html = cachedHtml;
  let fetched = false;
  if (!cacheMatches) {
    onProgress?.({ step: "fetch", url: job.html });
    html = await fetchHtml(job.html, { fetchImpl, retryDelaysMs, timeoutMs });
    await mkdir(job.rawDir, { recursive: true });
    await writeFile(pageFile, html);
    await writeFile(urlFile, `${job.html}\n`);
    fetched = true;
  }

  onProgress?.({ step: "extract" });
  const article = extractHtmlArticle(html, {
    url: job.html,
    title: job.title,
  });
  const imageCount = article.media.filter(
    (entry) => entry.kind === "image",
  ).length;
  onProgress?.({ step: "images", total: imageCount, cached: !fetched });
  const images = await downloadImages(article.media, {
    dir: job.rawDir,
    fetchImpl,
    retryDelaysMs,
    timeoutMs,
    overwrite: fetched,
  });

  return { ...article, images, pageFile, fetched };
}

export async function loadHtmlArticle(job) {
  const pageFile = join(job.rawDir, "page.html");
  const urlFile = join(job.rawDir, "page.url");
  const html = await readFile(pageFile, "utf8").catch(() => {
    throw new Error(
      `transcript HTML not downloaded: ${pageFile}; run generate-markdown again`,
    );
  });
  const cachedUrl = await readFile(urlFile, "utf8").catch(() => null);
  if (normalizedHttpUrl(cachedUrl) !== job.html) {
    throw new Error(
      `transcript HTML page does not match ${job.html}: ${pageFile}; run generate-markdown again`,
    );
  }

  const article = extractHtmlArticle(html, {
    url: job.html,
    title: job.title,
  });
  const images = await existingImages(article.media, job.rawDir);
  return { ...article, images, pageFile };
}

function escapeAlt(text) {
  return `${text ?? ""}`
    .replace(/\\/g, "\\\\")
    .replace(/\]/g, "\\]")
    .replace(/\s+/g, " ")
    .trim();
}

function videoLabel(lang, start) {
  const english = `${lang ?? ""}`.toLowerCase().startsWith("en");
  const base = english ? "YouTube video" : "Vidéo YouTube";
  const timestamp = formatTimestamp(start);
  if (!timestamp) return base;
  return `${base} — ${english ? "excerpt at" : "extrait à"} ${timestamp}`;
}

function embedLabel(lang) {
  return `${lang ?? ""}`.toLowerCase().startsWith("en")
    ? "Embedded video"
    : "Vidéo intégrée";
}

export function mediaMarkdown(
  media,
  { images = new Map(), linkPrefix = "", lang = "fr" } = {},
) {
  const prefix = `${linkPrefix ?? ""}`.replace(/\/+$/, "");

  return media.map((entry) => {
    if (entry.kind === "image") {
      const fileName = images.get(entry.url);
      if (!fileName) {
        throw new Error(`image was not downloaded: ${entry.url}`);
      }
      const path = prefix ? `${prefix}/${fileName}` : fileName;
      return {
        token: entry.token,
        markdown: `![${escapeAlt(entry.alt)}](${path})`,
      };
    }

    if (entry.kind === "youtube") {
      const timestamp = formatTimestamp(entry.start);
      const url = timestamp
        ? `${entry.url}${entry.url.includes("?") ? "&" : "?"}t=${entry.start}s`
        : entry.url;
      return {
        token: entry.token,
        markdown: `[${videoLabel(lang, entry.start)}](${url.replace(/\)/g, "%29")})`,
      };
    }

    return {
      token: entry.token,
      markdown: `[${embedLabel(lang)}](${entry.url.replace(/\)/g, "%29")})`,
    };
  });
}

export function replaceMediaTokens(body, items) {
  const text = `${body ?? ""}`;
  const positions = [];

  for (const item of items) {
    const count = text.split(item.token).length - 1;
    if (count !== 1) {
      throw new Error(
        `media marker ${item.token} found ${count} time(s) in the LLM output, expected exactly 1`,
      );
    }
    positions.push({ token: item.token, position: text.indexOf(item.token) });
  }

  for (let index = 1; index < positions.length; index++) {
    if (positions[index].position < positions[index - 1].position) {
      throw new Error(
        `media marker ${positions[index].token} is out of order in the LLM output`,
      );
    }
  }

  let output = text;
  for (const item of items) {
    output = output.replace(item.token, item.markdown);
  }

  const unknown = output.match(MEDIA_TOKEN_ANY);
  if (unknown) {
    throw new Error(`unknown media marker in the LLM output: ${unknown[0]}`);
  }

  return output;
}

const TURN_MARKER = /^(\s*)(\*\*)?([A-Z][A-Z0-9-]{0,3})(\*\*)?\s*[–—-]\s*/;

export function speakerInitials(body) {
  const initials = new Set();
  for (const block of `${body ?? ""}`.split(/\n{2,}/)) {
    const match = TURN_MARKER.exec(block.trimStart());
    if (match) initials.add(match[3].toUpperCase());
  }
  return [...initials];
}

export function speakerNamesPrompt({
  videoTitle = "",
  pageTitle = "",
  byline = "",
  authors = [],
  siteName = "",
  body = "",
  initials = [],
} = {}) {
  if (initials.length === 0) return null;

  const sample = (() => {
    const text = stripMediaTokens(body);
    if (text.length <= 10_000) return text;
    return [text.slice(0, 8000), "", "[...]", "", text.slice(-2000)].join("\n");
  })();

  return [
    `Video title: ${videoTitle}`,
    `Page title: ${pageTitle}`,
    `Page byline: ${byline}`,
    `Known authors: ${authors.join(", ")}`,
    `Website: ${siteName}`,
    `Initials: ${initials.join(", ")}`,
    "",
    "Transcript excerpt:",
    sample,
    "",
    "Return only the JSON object with the speaker names.",
  ].join("\n");
}

export function parseSpeakerNames(text, initials = []) {
  const raw = `${text ?? ""}`.trim();
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  const json =
    first >= 0 && last > first ? cleaned.slice(first, last + 1) : cleaned;

  let data;
  try {
    data = JSON.parse(json);
  } catch {
    return {};
  }

  const allowed = new Set(initials.map((initial) => `${initial}`.toUpperCase()));
  const names = {};
  if (!Array.isArray(data?.speakers)) return names;

  for (const speaker of data.speakers) {
    const initial = `${speaker?.initial ?? ""}`.trim().toUpperCase();
    const name = `${speaker?.name ?? ""}`
      .replace(/[*_`]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[–—-]+$/, "")
      .trim();
    const confidence = `${speaker?.confidence ?? ""}`.toLowerCase();
    if (!initial || !name || confidence !== "high") continue;
    if (!/^[A-Z][A-Z0-9-]{0,3}$/.test(initial)) continue;
    if (allowed.size > 0 && !allowed.has(initial)) continue;
    if (names[initial]) continue;
    names[initial] = name.slice(0, 60);
  }

  return names;
}

export function applySpeakerNames(body, names) {
  const entries = Object.entries(names ?? {}).filter(
    ([initial, name]) => initial && name,
  );
  if (entries.length === 0) return { body, applied: {} };

  const applied = {};
  const blocks = `${body ?? ""}`.split(/\n{2,}/).map((block) => {
    const match = TURN_MARKER.exec(block.trimStart());
    if (!match) return block;

    const initial = match[3].toUpperCase();
    const name = entries.find(([key]) => key.toUpperCase() === initial)?.[1];
    if (!name) return block;

    applied[initial] = name;
    return block.replace(
      TURN_MARKER,
      (_marker, whitespace, _open, _initial, _close) =>
        `${whitespace}${name} – `,
    );
  });

  return { body: blocks.join("\n\n"), applied };
}
