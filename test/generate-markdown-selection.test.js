import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runGenerateMarkdown } from "../src/generate-markdown.js";

const ID = "2zZRFJ1oXHA";

function feedWith(video) {
  return [
    {
      title: "Chaîne",
      url: "https://www.youtube.com/@chaine",
      videos: [
        {
          title: "Essai",
          date: "2026-01-02",
          url: `https://www.youtube.com/watch?v=${ID}`,
          download_vtt: { fr: true },
          generate_markdown: { fr: true },
          ...video,
        },
      ],
    },
  ];
}

async function tempDir() {
  return mkdtemp(join(tmpdir(), "yt-to-md-select-"));
}

async function capture(run) {
  const logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(args.join(" "));
  try {
    await run();
  } finally {
    console.error = original;
  }
  return logs.join("\n");
}

test("runGenerateMarkdown --list shows the selected markdown", async () => {
  const dir = await tempDir();
  try {
    const output = await capture(() =>
      runGenerateMarkdown({
        feed: feedWith(),
        dir,
        videoIds: [ID],
        list: true,
      }),
    );

    assert.match(output, /1 markdown\(s\) selected/);
    assert.match(output, /2026-01-02_essai\.fr\.md/);
    assert.match(output, /generate_markdown: yes/);
    assert.match(output, /markdown: missing/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runGenerateMarkdown --list reports an id outside the feed", async () => {
  const dir = await tempDir();
  try {
    const output = await capture(() =>
      runGenerateMarkdown({
        feed: feedWith(),
        dir,
        videoIds: ["zzzzzzzzzzz"],
        list: true,
      }),
    );

    assert.match(output, /0 markdown\(s\) selected/);
    assert.match(output, /not in the feed: zzzzzzzzzzz/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runGenerateMarkdown rejects a video outside the feed", async () => {
  const dir = await tempDir();
  try {
    await assert.rejects(
      runGenerateMarkdown({
        feed: feedWith(),
        dir,
        videoIds: ["zzzzzzzzzzz"],
      }),
      /video not found in the feed/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runGenerateMarkdown rejects a video without generate_markdown", async () => {
  const dir = await tempDir();
  try {
    const feed = feedWith();
    delete feed[0].videos[0].generate_markdown;
    await assert.rejects(
      runGenerateMarkdown({ feed, dir, videoIds: [ID] }),
      /no generate_markdown for the selected video/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runGenerateMarkdown rejects a video without a transcript source", async () => {
  const dir = await tempDir();
  try {
    const feed = feedWith();
    delete feed[0].videos[0].download_vtt;
    await assert.rejects(
      runGenerateMarkdown({ feed, dir, videoIds: [ID] }),
      /no transcript source for the selected video/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
