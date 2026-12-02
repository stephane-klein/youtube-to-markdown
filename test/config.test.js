import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  configFiles,
  loadConfig,
  loadEnv,
  resolveContentsDir,
  saveConfig,
} from "../src/config.js";

function workspace(t, files) {
  const dir = mkdtempSync(join(tmpdir(), "youtube-to-markdown-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return dir;
}

const titles = (config) => config.feed.map((entry) => entry.title);

test("loadEnv reads the contents path from YT_TO_MD_CONTENTS_PATH", () => {
  const env = loadEnv({ YT_TO_MD_CONTENTS_PATH: "/var/lib/yt-artifacts" });
  assert.equal(env.contentsPath, "/var/lib/yt-artifacts");
});

test("resolveContentsDir falls back to contents next to the configuration", () => {
  assert.equal(
    resolveContentsDir({ configDir: "/project/config" }),
    "/project/config/contents",
  );
});

test("resolveContentsDir uses contents_path from the configuration", () => {
  assert.equal(
    resolveContentsDir({
      configDir: "/project/config",
      config: { contents_path: "artifacts" },
    }),
    "/project/config/artifacts",
  );
});

test("resolveContentsDir prefers the override over the configuration", () => {
  assert.equal(
    resolveContentsDir({
      configDir: "/project/config",
      override: "out",
      config: { contents_path: "artifacts" },
    }),
    "/project/config/out",
  );
});

test("resolveContentsDir keeps an absolute override", () => {
  assert.equal(
    resolveContentsDir({
      configDir: "/project/config",
      override: "/srv/yt-artifacts",
      config: { contents_path: "artifacts" },
    }),
    "/srv/yt-artifacts",
  );
});

test("loadConfig puts included sources before the inline ones", (t) => {
  const dir = workspace(t, {
    "config.yaml": [
      "model_id: test",
      "include:",
      "  - feeds/a.yaml",
      "feed:",
      "  - title: Inline",
      "    url: https://example.com/inline",
      "",
    ].join("\n"),
    "feeds/a.yaml": [
      "- title: Included",
      "  url: https://example.com/a",
      "",
    ].join("\n"),
  });

  const config = loadConfig(join(dir, "config.yaml"));

  assert.deepEqual(titles(config), ["Included", "Inline"]);
  assert.equal(config.model_id, "test");
  assert.equal(configFiles(config).length, 2);
});

test("loadConfig resolves a nested include next to the including file", (t) => {
  const dir = workspace(t, {
    "config.yaml": "include:\n  - feeds/a.yaml\n",
    "feeds/a.yaml": [
      "include:",
      "  - more/b.yaml",
      "feed:",
      "  - title: A",
      "    url: https://example.com/a",
      "",
    ].join("\n"),
    "feeds/more/b.yaml": "- title: B\n  url: https://example.com/b\n",
  });

  assert.deepEqual(titles(loadConfig(join(dir, "config.yaml"))), ["B", "A"]);
});

test("loadConfig expands a glob in file name order", (t) => {
  const dir = workspace(t, {
    "config.yaml": "include:\n  - feeds/*.yaml\n",
    "feeds/b.yaml": "- title: B\n  url: https://example.com/b\n",
    "feeds/a.yaml": "- title: A\n  url: https://example.com/a\n",
  });

  assert.deepEqual(titles(loadConfig(join(dir, "config.yaml"))), ["A", "B"]);
});

test("loadConfig fails on a glob with no match", (t) => {
  const dir = workspace(t, {
    "config.yaml": "include:\n  - feeds/*.yaml\n",
  });

  assert.throws(
    () => loadConfig(join(dir, "config.yaml")),
    /no file matches include "feeds\/\*\.yaml"/,
  );
});

test("loadConfig reports an include cycle", (t) => {
  const dir = workspace(t, {
    "config.yaml": "include:\n  - a.yaml\n",
    "a.yaml": "include:\n  - b.yaml\n",
    "b.yaml": "include:\n  - a.yaml\n",
  });

  assert.throws(
    () => loadConfig(join(dir, "config.yaml")),
    /include cycle: .*a\.yaml -> .*b\.yaml -> .*a\.yaml/,
  );
});

test("loadConfig reports the file that includes a missing file", (t) => {
  const dir = workspace(t, {
    "config.yaml": "include:\n  - feeds/missing.yaml\n",
  });

  assert.throws(
    () => loadConfig(join(dir, "config.yaml")),
    /file not found: .*missing\.yaml/,
  );
});

test("loadConfig rejects a source declared twice", (t) => {
  const dir = workspace(t, {
    "config.yaml": "include:\n  - a.yaml\n  - b.yaml\n",
    "a.yaml": "- title: A\n  url: https://example.com/same\n",
    "b.yaml": "- title: B\n  url: https://example.com/same\n",
  });

  assert.throws(
    () => loadConfig(join(dir, "config.yaml")),
    /duplicate source https:\/\/example\.com\/same in .*a\.yaml and .*b\.yaml/,
  );
});

test("loadConfig rejects settings in an included file", (t) => {
  const dir = workspace(t, {
    "config.yaml": "include:\n  - a.yaml\n",
    "a.yaml": "model_id: nope\nfeed: []\n",
  });

  assert.throws(
    () => loadConfig(join(dir, "config.yaml")),
    /may only hold feed and include \(found: model_id\)/,
  );
});

test("loadConfig rejects an include marker inside the source list", (t) => {
  const dir = workspace(t, {
    "config.yaml": "feed:\n  - include: a.yaml\n",
  });

  assert.throws(
    () => loadConfig(join(dir, "config.yaml")),
    /include paths belong next to feed, not inside a source/,
  );
});

test("saveConfig writes videos back to the file that holds the source", (t) => {
  const dir = workspace(t, {
    "config.yaml": [
      "model_id: test",
      "# keep the root untouched",
      "include:",
      "  - feeds/a.yaml",
      "feed: []",
      "",
    ].join("\n"),
    "feeds/a.yaml": [
      "# channel comment",
      "- title: A",
      "  url: https://example.com/a",
      "  videos: []",
      "",
    ].join("\n"),
  });
  const rootPath = join(dir, "config.yaml");
  const includePath = join(dir, "feeds/a.yaml");
  const rootBefore = readFileSync(rootPath, "utf8");

  const config = loadConfig(rootPath);
  config.feed[0].videos = [
    { title: { fr: "Un" }, date: "2024-01-02", url: "https://example.com/v" },
  ];
  saveConfig(rootPath, config);

  const included = readFileSync(includePath, "utf8");
  assert.match(included, /# channel comment/);
  assert.match(included, /https:\/\/example\.com\/v/);
  assert.doesNotMatch(included, /include/);
  assert.equal(readFileSync(rootPath, "utf8"), rootBefore);
});

test("saveConfig fills an empty source title", (t) => {
  const dir = workspace(t, {
    "config.yaml": "include:\n  - a.yaml\n",
    "a.yaml": "- url: https://example.com/a\n  videos: []\n",
  });
  const rootPath = join(dir, "config.yaml");

  const config = loadConfig(rootPath);
  config.feed[0].title = "Found later";
  saveConfig(rootPath, config);

  assert.match(readFileSync(join(dir, "a.yaml"), "utf8"), /title: Found later/);
});

test("saveConfig does not rewrite an unchanged file", (t) => {
  const dir = workspace(t, {
    "config.yaml": "include:\n  - a.yaml\n",
    "a.yaml": "- title: A\n  url: https://example.com/a\n  videos: []\n",
  });
  const includePath = join(dir, "a.yaml");
  const old = new Date("2020-01-01T00:00:00Z");
  utimesSync(includePath, old, old);

  saveConfig(join(dir, "config.yaml"), loadConfig(join(dir, "config.yaml")));

  assert.equal(statSync(includePath).mtime.getTime(), old.getTime());
});

test("saveConfig keeps comments in a single file configuration", (t) => {
  const dir = workspace(t, {
    "config.yaml": [
      "# root comment",
      "feed:",
      "  # source comment",
      "  - title: A",
      "    url: https://example.com/a",
      "    videos: []",
      "",
    ].join("\n"),
  });
  const rootPath = join(dir, "config.yaml");

  const config = loadConfig(rootPath);
  config.feed[0].videos = [{ title: { fr: "Un" }, url: "https://example.com/v" }];
  saveConfig(rootPath, config);

  const saved = readFileSync(rootPath, "utf8");
  assert.match(saved, /# root comment/);
  assert.match(saved, /# source comment/);
  assert.match(saved, /url: https:\/\/example\.com\/a/);
  assert.match(saved, /fr: Un/);
});
