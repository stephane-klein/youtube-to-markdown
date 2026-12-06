import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isShort,
  mergeVideos,
  parseMetadataLine,
} from "../src/extract-video-metadata.js";

test("isShort matches a watch URL whose id is a known short", () => {
  const shortIds = new Set(["kX6wJ6P8vhE"]);
  assert.equal(
    isShort("https://www.youtube.com/watch?v=kX6wJ6P8vhE", shortIds),
    true,
  );
});

test("isShort keeps a watch URL that is not a known short", () => {
  const shortIds = new Set(["kX6wJ6P8vhE"]);
  assert.equal(
    isShort("https://www.youtube.com/watch?v=PxRPpdzmbUQ", shortIds),
    false,
  );
});

test("isShort matches a /shorts/ URL without the id set", () => {
  assert.equal(
    isShort("https://www.youtube.com/shorts/kX6wJ6P8vhE", new Set()),
    true,
  );
});

test("isShort ignores an empty URL", () => {
  assert.equal(isShort(undefined, new Set()), false);
});

test("parseMetadataLine reads the date and the duration", () => {
  assert.deepEqual(parseMetadataLine("abc|20160212|460"), {
    id: "abc",
    date: "2016-02-12",
    duration: 460,
  });
});

test("parseMetadataLine accepts an unknown date or duration", () => {
  assert.deepEqual(parseMetadataLine("abc|NA|NA"), {
    id: "abc",
    date: "",
    duration: undefined,
  });
  assert.deepEqual(parseMetadataLine("abc|20160212|NA"), {
    id: "abc",
    date: "2016-02-12",
    duration: undefined,
  });
  assert.deepEqual(parseMetadataLine("abc|NA|460"), {
    id: "abc",
    date: "",
    duration: 460,
  });
});

test("parseMetadataLine rounds the duration to whole seconds", () => {
  assert.equal(parseMetadataLine("abc|20160212|460.4").duration, 460);
  assert.equal(parseMetadataLine("abc|20160212|460.6").duration, 461);
});

test("mergeVideos keeps a known duration when the fetch returns none", () => {
  const existing = [
    {
      date: "2016-02-12",
      duration: 460,
      url: "https://www.youtube.com/watch?v=abc",
    },
  ];
  const fetched = [
    { title: { fr: "Title" }, date: "2016-02-12", url: existing[0].url },
  ];
  const [video] = mergeVideos(existing, fetched);
  assert.equal(video.duration, 460);
});

test("mergeVideos takes the freshly fetched duration", () => {
  const existing = [
    {
      date: "2016-02-12",
      duration: 460,
      url: "https://www.youtube.com/watch?v=abc",
    },
  ];
  const fetched = [
    {
      title: { fr: "Title" },
      date: "2016-02-12",
      duration: 500,
      url: existing[0].url,
    },
  ];
  const [video] = mergeVideos(existing, fetched);
  assert.equal(video.duration, 500);
});
