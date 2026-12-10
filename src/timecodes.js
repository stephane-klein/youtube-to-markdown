import { splitBlocks } from "./chunk.js";
import { dedupeCues, parseVttCues, splitMarkdown } from "./vtt-cues.js";

const ALIGN_WINDOW = 4000;
const ALIGN_LOOKBACK = 40;
const ALIGN_OVERLAP = 20;
const ALIGN_WORDS = 14;
const MIN_WORDS = 3;
const EXACT_WORDS = 8;

const TIMECODE_PREFIX =
  /^\[\d{1,2}:\d{2}(?::\d{2})?\](?:\([^)\n]*\))?[ \t]+/;
const TIMECODE_LINE =
  /^\[\d{1,2}:\d{2}(?::\d{2})?\](?:\([^)\n]*\))?/m;
const SPEAKER_PREFIX = /^\*\*[^*\n]{1,80}\s?:\*\*[ \t]*/;
const HEADING = /^#{1,6}\s/;
const STRUCTURED = /^\s*(?:[-*]|\d+\.|\||>)\s/;

export function alignmentTokens(text) {
  return `${text ?? ""}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

export function buildTimeline(vtt) {
  const lines = dedupeCues(parseVttCues(vtt));
  const tokens = [];
  for (const line of lines) {
    for (const text of alignmentTokens(line.text)) {
      tokens.push({ text, start: line.start });
    }
  }
  return {
    tokens,
    duration: lines.length > 0 ? lines[lines.length - 1].start : 0,
  };
}

function blockText(raw) {
  let text = `${raw ?? ""}`.trim();
  if (!text || HEADING.test(text) || STRUCTURED.test(text)) return "";
  text = text.replace(TIMECODE_PREFIX, "");
  text = text.replace(SPEAKER_PREFIX, "");
  return text.trim();
}

function overlap(words, tokens, at, size) {
  const counts = new Map();
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);

  let score = 0;
  const end = Math.min(tokens.length, at + size);
  for (let index = at; index < end; index++) {
    const count = counts.get(tokens[index].text) ?? 0;
    if (count > 0) {
      score++;
      counts.set(tokens[index].text, count - 1);
    }
  }
  return score;
}

function findMatch(tokens, words, cursor, window, lookback) {
  const from = Math.max(0, cursor - lookback);
  const to = Math.min(tokens.length - 1, cursor + window);
  const maxExact = Math.min(EXACT_WORDS, words.length);

  for (let size = maxExact; size >= MIN_WORDS; size--) {
    for (let at = from; at + size <= to + 1; at++) {
      let match = true;
      for (let offset = 0; offset < size; offset++) {
        if (tokens[at + offset].text !== words[offset]) {
          match = false;
          break;
        }
      }
      if (match) return { at, score: size };
    }
  }

  const need = Math.min(
    EXACT_WORDS,
    Math.max(MIN_WORDS, Math.ceil(words.length * 0.5)),
  );
  let best = null;
  const last = Math.min(tokens.length - ALIGN_OVERLAP, to);
  for (let at = from; at <= last; at++) {
    const score = overlap(words, tokens, at, ALIGN_OVERLAP);
    if (score > (best?.score ?? 0)) best = { at, score };
  }
  return best && best.score >= need ? best : null;
}

export function alignBlocks(body, timeline, { window = ALIGN_WINDOW } = {}) {
  const anchors = [];
  const tokens = timeline?.tokens ?? [];
  if (tokens.length === 0) return anchors;

  let cursor = 0;
  let lastSeconds = -1;

  splitBlocks(body).forEach((raw, index) => {
    const text = blockText(raw);
    if (!text) return;

    const words = alignmentTokens(text).slice(0, ALIGN_WORDS);
    if (words.length < MIN_WORDS) return;

    let found = findMatch(tokens, words, cursor, window, ALIGN_LOOKBACK);
    if (!found) return;

    let seconds = Math.max(0, Math.floor(tokens[found.at].start));
    if (seconds < lastSeconds) {
      found = findMatch(tokens, words, cursor, window, 0);
      if (!found) return;
      seconds = Math.max(0, Math.floor(tokens[found.at].start));
      if (seconds < lastSeconds) return;
    }

    anchors.push({ index, seconds });
    lastSeconds = seconds;
    cursor = found.at + Math.max(1, Math.min(5, words.length));
  });

  return anchors;
}

export function formatTimecode(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

export function hasTimecodeMarkers(body) {
  return TIMECODE_LINE.test(`${body ?? ""}`);
}

export function setFrontmatterTimecodes(front, hasTimecodes) {
  if (!front) return { front, changed: false };

  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(front);
  if (!match) return { front, changed: false };

  const lines = match[1];
  const field = `has_timecodes: ${hasTimecodes ? "true" : "false"}`;
  let next;
  if (/^has_timecodes:.*$/m.test(lines)) {
    next = lines.replace(/^has_timecodes:.*$/m, field);
  } else if (/^transcript_source:.*$/m.test(lines)) {
    next = lines.replace(
      /^transcript_source:.*$/m,
      (line) => `${line}\n${field}`,
    );
  } else {
    next = `${lines}\n${field}`;
  }

  if (next === lines) return { front, changed: false };

  const tail = match[0].endsWith("\n") ? "\n" : "";
  return { front: `---\n${next}\n---${tail}`, changed: true };
}

export function addTimecodesToMarkdown(
  source,
  { timeline, interval = 0, wrap } = {},
) {
  const text = `${source ?? ""}`;
  const { front, title, body } = splitMarkdown(text);

  if ((timeline?.tokens ?? []).length === 0) {
    const hasTimecodes = hasTimecodeMarkers(body);
    const field = setFrontmatterTimecodes(front, hasTimecodes);
    const content = field.changed
      ? `${field.front}${text.slice(front.length)}`
      : text;
    return {
      content,
      changed: content !== text,
      added: 0,
      total: 0,
      hasTimecodes,
      fieldChanged: field.changed,
    };
  }

  const blocks = splitBlocks(body);
  const anchors = new Map(
    alignBlocks(body, timeline).map(({ index, seconds }) => [index, seconds]),
  );
  const gap = Math.max(0, Number(interval) || 0);

  let last = -Infinity;
  let added = 0;
  const out = blocks.map((raw, index) => {
    const value = `${raw ?? ""}`.trim();
    if (!value) return "";

    const stripped = value.replace(TIMECODE_PREFIX, "");
    const seconds = anchors.get(index);
    if (seconds === undefined) return stripped;
    if (gap > 0 && seconds - last < gap) return stripped;

    last = seconds;
    added++;
    return `[${formatTimecode(seconds)}] ${stripped}`;
  });

  let nextBody = out.filter(Boolean).join("\n\n");
  if (typeof wrap === "function" && nextBody) nextBody = wrap(nextBody);

  const hasTimecodes = hasTimecodeMarkers(nextBody);
  const field = setFrontmatterTimecodes(front, hasTimecodes);
  const prefix = `${field.front}${title}`;
  const separator =
    prefix === ""
      ? ""
      : prefix.endsWith("\n\n")
        ? ""
        : prefix.endsWith("\n")
          ? "\n"
          : "\n\n";
  const ending = text.endsWith("\n") ? "\n" : "";
  const content = nextBody
    ? `${prefix}${separator}${nextBody}${ending}`
    : `${field.front}${text.slice(front.length)}`;

  return {
    content,
    changed: content !== text,
    added,
    total: anchors.size,
    hasTimecodes,
    fieldChanged: field.changed,
  };
}
