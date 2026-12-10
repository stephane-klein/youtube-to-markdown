import assert from "node:assert/strict";
import test from "node:test";
import { hardWrap } from "../src/generate-markdown.js";
import {
  addTimecodesToMarkdown,
  alignBlocks,
  alignmentTokens,
  buildTimeline,
  formatTimecode,
} from "../src/timecodes.js";

const VTT = [
  "WEBVTT",
  "",
  "00:00:00.000 --> 00:00:04.000",
  "Bonjour et bienvenue dans cette vidéo.",
  "",
  "00:00:04.000 --> 00:00:08.000",
  "Nous allons parler de la finance.",
  "",
  "00:00:08.000 --> 00:00:12.000",
  "Le capital fixe et le capital circulant.",
  "",
  "00:00:12.000 --> 00:00:16.000",
  "Adam Smith avait beaucoup insisté sur ce point.",
  "",
].join("\n");

const BODY = [
  "Bonjour et bienvenue dans cette vidéo.",
  "Nous allons parler de la finance.",
  "Le capital fixe et le capital circulant.",
  "Adam Smith avait beaucoup insisté sur ce point.",
].join("\n\n");

test("formatTimecode writes minutes below one hour", () => {
  assert.equal(formatTimecode(0), "0:00");
  assert.equal(formatTimecode(5), "0:05");
  assert.equal(formatTimecode(65), "1:05");
  assert.equal(formatTimecode(600), "10:00");
});

test("formatTimecode writes hours above one hour", () => {
  assert.equal(formatTimecode(3665), "1:01:05");
  assert.equal(formatTimecode(36000), "10:00:00");
});

test("alignmentTokens lowercases, strips accents and punctuation", () => {
  assert.deepEqual(alignmentTokens("L'été, déjà !"), ["l", "ete", "deja"]);
});

test("buildTimeline keeps the start of every cue line", () => {
  const timeline = buildTimeline(VTT);
  assert.equal(timeline.tokens[0].text, "bonjour");
  assert.equal(timeline.tokens[0].start, 0);
  const capital = timeline.tokens.find((token) => token.text === "capital");
  assert.equal(capital.start, 8);
  assert.equal(timeline.duration, 12);
});

test("alignBlocks matches each paragraph in order", () => {
  const anchors = alignBlocks(BODY, buildTimeline(VTT));
  assert.deepEqual(anchors, [
    { index: 0, seconds: 0 },
    { index: 1, seconds: 4 },
    { index: 2, seconds: 8 },
    { index: 3, seconds: 12 },
  ]);
});

test("alignBlocks tolerates a lightly rewritten opening", () => {
  const body = "Bonjour, bienvenue dans cette vidéo.";
  const anchors = alignBlocks(body, buildTimeline(VTT));
  assert.deepEqual(anchors, [{ index: 0, seconds: 0 }]);
});

test("alignBlocks keeps the times increasing on a repeated phrase", () => {
  const vtt = [
    "WEBVTT",
    "",
    "00:00:00.000 --> 00:00:04.000",
    "Merci beaucoup à tous.",
    "",
    "00:00:04.000 --> 00:00:08.000",
    "Nous allons parler de la finance.",
    "",
    "00:00:08.000 --> 00:00:12.000",
    "Le capital fixe.",
    "",
    "00:00:12.000 --> 00:00:16.000",
    "Nous allons parler de la finance.",
    "",
  ].join("\n");
  const body = [
    "Merci beaucoup à tous.",
    "Nous allons parler de la finance.",
    "Le capital fixe.",
    "Nous allons parler de la finance.",
  ].join("\n\n");

  const anchors = alignBlocks(body, buildTimeline(vtt));
  assert.deepEqual(anchors, [
    { index: 0, seconds: 0 },
    { index: 1, seconds: 4 },
    { index: 2, seconds: 8 },
    { index: 3, seconds: 12 },
  ]);
});

test("alignBlocks skips a block that does not match", () => {
  const body = ["Bonjour et bienvenue dans cette vidéo.", "Zorglub plane."].join(
    "\n\n",
  );
  const anchors = alignBlocks(body, buildTimeline(VTT));
  assert.deepEqual(anchors, [{ index: 0, seconds: 0 }]);
});

test("alignBlocks ignores headings, lists and short blocks", () => {
  const body = [
    "## Une section",
    "- un point",
    "Oui.",
    "Bonjour et bienvenue dans cette vidéo.",
  ].join("\n\n");
  const anchors = alignBlocks(body, buildTimeline(VTT));
  assert.deepEqual(anchors, [{ index: 3, seconds: 0 }]);
});

test("addTimecodesToMarkdown keeps the frontmatter, the title and the layout", () => {
  const source = [
    "---",
    "source_url: https://www.youtube.com/watch?v=abc",
    "---",
    "",
    "# Un titre",
    "",
    BODY,
    "",
  ].join("\n");

  const result = addTimecodesToMarkdown(source, {
    timeline: buildTimeline(VTT),
    wrap: hardWrap,
  });

  assert.equal(result.added, 4);
  assert.match(result.content, /^---\nsource_url: /);
  assert.match(result.content, /\n# Un titre\n\n\[0:00\] Bonjour/);
  assert.match(result.content, /\n\[0:04\] Nous allons/);
  assert.match(result.content, /\n\[0:08\] Le capital/);
  assert.match(result.content, /\n\[0:12\] Adam Smith/);
  assert.equal(result.content.endsWith("\n"), true);
});

test("addTimecodesToMarkdown is idempotent", () => {
  const timeline = buildTimeline(VTT);
  const first = addTimecodesToMarkdown(BODY, { timeline, wrap: hardWrap });
  const second = addTimecodesToMarkdown(first.content, {
    timeline,
    wrap: hardWrap,
  });

  assert.equal(second.changed, false);
  assert.equal(second.content, first.content);
  assert.equal(second.added, 4);
});

test("addTimecodesToMarkdown puts the timecode before a speaker label", () => {
  const body = "**Gilles :** Bonjour et bienvenue dans cette vidéo.";
  const result = addTimecodesToMarkdown(body, {
    timeline: buildTimeline(VTT),
  });

  assert.match(result.content, /^\[0:00\] \*\*Gilles :\*\* Bonjour/);
});

test("addTimecodesToMarkdown honours the minimum interval", () => {
  const result = addTimecodesToMarkdown(BODY, {
    timeline: buildTimeline(VTT),
    interval: 10,
  });

  assert.equal(result.added, 2);
  assert.match(result.content, /\[0:00\] Bonjour/);
  assert.doesNotMatch(result.content, /\[0:04\]/);
  assert.doesNotMatch(result.content, /\[0:08\]/);
  assert.match(result.content, /\[0:12\] Adam Smith/);
});

test("addTimecodesToMarkdown leaves a matched body without timecodes when the timeline is empty", () => {
  const result = addTimecodesToMarkdown(BODY, { timeline: { tokens: [] } });
  assert.equal(result.changed, false);
  assert.equal(result.added, 0);
});

test("addTimecodesToMarkdown writes has_timecodes in the frontmatter", () => {
  const source = [
    "---",
    "source_url: https://www.youtube.com/watch?v=abc",
    "transcript_source: vtt",
    "---",
    "",
    "# Un titre",
    "",
    BODY,
    "",
  ].join("\n");

  const result = addTimecodesToMarkdown(source, {
    timeline: buildTimeline(VTT),
    wrap: hardWrap,
  });

  assert.equal(result.hasTimecodes, true);
  assert.equal(result.fieldChanged, true);
  assert.match(result.content, /^transcript_source: vtt$/m);
  assert.match(result.content, /^has_timecodes: true$/m);
  assert.ok(
    result.content.indexOf("transcript_source:") <
      result.content.indexOf("has_timecodes:"),
  );
});

test("addTimecodesToMarkdown writes has_timecodes: false without markers", () => {
  const source = [
    "---",
    "source_url: https://www.youtube.com/watch?v=abc",
    "transcript_source: pdf",
    "---",
    "",
    "# Un titre",
    "",
    "Zorglub plane.",
    "",
  ].join("\n");

  const result = addTimecodesToMarkdown(source, {
    timeline: { tokens: [] },
  });

  assert.equal(result.hasTimecodes, false);
  assert.equal(result.fieldChanged, true);
  assert.match(result.content, /^has_timecodes: false$/m);
});

test("addTimecodesToMarkdown corrects an existing has_timecodes field", () => {
  const source = [
    "---",
    "source_url: https://www.youtube.com/watch?v=abc",
    "transcript_source: pdf",
    "has_timecodes: true",
    "---",
    "",
    "# Un titre",
    "",
    "Zorglub plane.",
    "",
  ].join("\n");

  const result = addTimecodesToMarkdown(source, {
    timeline: { tokens: [] },
  });

  assert.equal(result.hasTimecodes, false);
  assert.equal(result.fieldChanged, true);
  assert.match(result.content, /^has_timecodes: false$/m);
  assert.doesNotMatch(result.content, /^has_timecodes: true$/m);
});

test("addTimecodesToMarkdown keeps the frontmatter idempotent", () => {
  const source = [
    "---",
    "source_url: https://www.youtube.com/watch?v=abc",
    "transcript_source: vtt",
    "has_timecodes: true",
    "---",
    "",
    "# Un titre",
    "",
    BODY,
    "",
  ].join("\n");

  const timeline = buildTimeline(VTT);
  const first = addTimecodesToMarkdown(source, { timeline, wrap: hardWrap });
  const second = addTimecodesToMarkdown(first.content, {
    timeline,
    wrap: hardWrap,
  });

  assert.equal(second.changed, false);
  assert.equal(second.content, first.content);
  assert.equal(second.fieldChanged, false);
});
