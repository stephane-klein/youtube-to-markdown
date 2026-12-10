import assert from "node:assert/strict";
import test from "node:test";
import {
  assertVideoIdsInFeed,
  feedVideoIds,
  parseLimit,
  parseVideoIds,
  parseYoutubeVideoId,
  requireYoutubeVideoId,
  selectJobsByVideoIds,
} from "../src/selection.js";

const ID = "2zZRFJ1oXHA";

test("parseYoutubeVideoId accepts the usual YouTube URL forms", () => {
  assert.equal(parseYoutubeVideoId(ID), ID);
  assert.equal(
    parseYoutubeVideoId(`https://www.youtube.com/watch?v=${ID}`),
    ID,
  );
  assert.equal(parseYoutubeVideoId(`youtube.com/watch?v=${ID}`), ID);
  assert.equal(
    parseYoutubeVideoId(`https://www.youtube.com/watch?v=${ID}&t=42s&list=PL1`),
    ID,
  );
  assert.equal(
    parseYoutubeVideoId(`https://youtu.be/${ID}?si=tracking`),
    ID,
  );
  assert.equal(
    parseYoutubeVideoId(`https://m.youtube.com/watch?v=${ID}`),
    ID,
  );
  assert.equal(
    parseYoutubeVideoId(`https://music.youtube.com/watch?v=${ID}`),
    ID,
  );
  assert.equal(
    parseYoutubeVideoId(`https://www.youtube.com/live/${ID}?feature=share`),
    ID,
  );
  assert.equal(
    parseYoutubeVideoId(`https://www.youtube.com/embed/${ID}`),
    ID,
  );
  assert.equal(
    parseYoutubeVideoId(`https://www.youtube-nocookie.com/embed/${ID}`),
    ID,
  );
  assert.equal(
    parseYoutubeVideoId(`https://www.youtube.com/shorts/${ID}`),
    ID,
  );
});

test("parseYoutubeVideoId rejects what is not a video", () => {
  assert.equal(
    parseYoutubeVideoId("https://www.youtube.com/playlist?list=PL1"),
    null,
  );
  assert.equal(
    parseYoutubeVideoId("https://www.youtube.com/@MonsieurPhi"),
    null,
  );
  assert.equal(
    parseYoutubeVideoId(`https://example.com/watch?v=${ID}`),
    null,
  );
  assert.equal(parseYoutubeVideoId("not a url"), null);
  assert.equal(parseYoutubeVideoId(""), null);
  assert.equal(parseYoutubeVideoId(null), null);
});

test("requireYoutubeVideoId throws on an invalid selector", () => {
  assert.throws(
    () => requireYoutubeVideoId("https://www.youtube.com/@MonsieurPhi"),
    /not a YouTube video URL or id/,
  );
});

test("parseVideoIds keeps the order and removes duplicates", () => {
  const ids = parseVideoIds([
    `https://www.youtube.com/watch?v=${ID}`,
    ID,
    "https://youtu.be/PxRPpdzmbUQ",
  ]);
  assert.deepEqual(ids, [ID, "PxRPpdzmbUQ"]);
  assert.deepEqual(parseVideoIds(undefined), []);
});

test("parseLimit accepts a positive integer and rejects the rest", () => {
  assert.equal(parseLimit(undefined), Infinity);
  assert.equal(parseLimit(""), Infinity);
  assert.equal(parseLimit("1"), 1);
  assert.equal(parseLimit(3), 3);
  assert.throws(() => parseLimit(0), /positive integer/);
  assert.throws(() => parseLimit(-1), /positive integer/);
  assert.throws(() => parseLimit(1.5), /positive integer/);
  assert.throws(() => parseLimit("abc"), /positive integer/);
});

test("feedVideoIds and assertVideoIdsInFeed compare video ids", () => {
  const feed = [
    {
      videos: [
        { url: `https://www.youtube.com/watch?v=${ID}` },
        { url: "https://youtu.be/PxRPpdzmbUQ?t=10" },
        { url: "https://www.youtube.com/@channel" },
      ],
    },
  ];
  const known = feedVideoIds(feed);
  assert.equal(known.has(ID), true);
  assert.equal(known.has("PxRPpdzmbUQ"), true);
  assert.equal(known.size, 2);

  assert.doesNotThrow(() => assertVideoIdsInFeed(feed, [ID]));
  assert.throws(
    () => assertVideoIdsInFeed(feed, ["zzzzzzzzzzz"]),
    /video not found in the feed/,
  );
});

test("selectJobsByVideoIds filters on the extracted id", () => {
  const jobs = [
    { name: "a", url: `https://www.youtube.com/watch?v=${ID}` },
    { name: "b", url: "https://youtu.be/PxRPpdzmbUQ?t=10" },
  ];
  assert.deepEqual(selectJobsByVideoIds(jobs, [ID]), [jobs[0]]);
  assert.deepEqual(
    selectJobsByVideoIds(jobs, ["PxRPpdzmbUQ", ID]),
    jobs,
  );
  assert.equal(selectJobsByVideoIds(jobs, []), jobs);
});
