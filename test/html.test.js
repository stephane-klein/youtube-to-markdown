import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  applySpeakerNames,
  downloadImages,
  extractHtmlArticle,
  fetchHtml,
  formatTimestamp,
  loadHtmlArticle,
  mediaMarkdown,
  parseSpeakerNames,
  parseStart,
  prepareHtmlSource,
  replaceMediaTokens,
  speakerInitials,
  speakerNamesPrompt,
} from "../src/html.js";

const fixture = fileURLToPath(
  new URL("./fixtures/article.html", import.meta.url),
);
const fixtureHtml = await readFile(fixture, "utf8");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lJ3nWQAAAABJRU5ErkJggg==",
  "base64",
);

const articleUrl = "https://example.com/article";
const imageUrl = "https://example.com/images/capture.png";

function article() {
  return extractHtmlArticle(fixtureHtml, {
    url: articleUrl,
    title: "Épisode de test",
  });
}

function fakeFetch({ pageUrl = articleUrl } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url === pageUrl) {
      return new Response(fixtureHtml, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    if (url === imageUrl) {
      return new Response(png, {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    }
    return new Response("not found", {
      status: 404,
      headers: { "content-type": "text/plain" },
    });
  };
  return { fetchImpl, calls };
}

async function exists(path) {
  return stat(path).then(() => true, () => false);
}

test("extractHtmlArticle isolates the article and keeps media", () => {
  const result = article();

  assert.match(result.markdown, /## Partie 1 : Le discours/);
  assert.match(result.markdown, /G – Bonjour Marina/);
  assert.equal(result.markdown.includes("Articles liés"), false);
  assert.equal(result.markdown.includes("Footer du site"), false);
  assert.equal(result.markdown.includes("Accueil / Économie"), false);
  assert.equal(result.markdown.includes("________________"), false);
  assert.match(result.markdown, /\[penser à faire une pause/);

  assert.equal(result.media.length, 2);
  const image = result.media.find((entry) => entry.kind === "image");
  assert.equal(image.url, imageUrl);
  assert.equal(image.alt, "Une capture d'écran de test");
  assert.equal(image.imageIndex, 1);

  const video = result.media.find((entry) => entry.kind === "youtube");
  assert.equal(video.url, "https://www.youtube.com/watch?v=abc123");
  assert.equal(video.start, 7);

  assert.ok(
    result.markdown.indexOf(image.token) < result.markdown.indexOf(video.token),
  );
});

test("parseStart accepts seconds and YouTube durations", () => {
  assert.equal(parseStart("7"), 7);
  assert.equal(parseStart("7s"), 7);
  assert.equal(parseStart("1m30s"), 90);
  assert.equal(parseStart("1h2m3s"), 3723);
  assert.equal(parseStart(""), null);
  assert.equal(parseStart("abc"), null);
});

test("formatTimestamp renders minutes and hours", () => {
  assert.equal(formatTimestamp(7), "0:07");
  assert.equal(formatTimestamp(133), "2:13");
  assert.equal(formatTimestamp(3723), "1:02:03");
  assert.equal(formatTimestamp(0), "");
});

test("mediaMarkdown writes local image links and timestamped videos", () => {
  const result = article();
  const images = new Map([[imageUrl, "image-1.png"]]);
  const items = mediaMarkdown(result.media, {
    images,
    linkPrefix: "raws/example/2026-04-14_episode.fr",
    lang: "fr",
  });

  assert.equal(
    items[0].markdown,
    "![Une capture d'écran de test](raws/example/2026-04-14_episode.fr/image-1.png)",
  );
  assert.equal(
    items[1].markdown,
    "[Vidéo YouTube — extrait à 0:07](https://www.youtube.com/watch?v=abc123&t=7s)",
  );

  const english = mediaMarkdown(result.media, {
    images,
    linkPrefix: "raws/example/2026-04-14_episode.en",
    lang: "en",
  });
  assert.equal(
    english[1].markdown,
    "[YouTube video — excerpt at 0:07](https://www.youtube.com/watch?v=abc123&t=7s)",
  );
});

test("replaceMediaTokens replaces in order and rejects invalid output", () => {
  const items = [
    { token: "@@YTMD-MEDIA-1@@", markdown: "![image](image-1.png)" },
    { token: "@@YTMD-MEDIA-2@@", markdown: "[video](https://example.com)" },
  ];

  assert.equal(
    replaceMediaTokens(
      `${items[0].token}\n\ntext\n\n${items[1].token}`,
      items,
    ),
    "![image](image-1.png)\n\ntext\n\n[video](https://example.com)",
  );

  assert.throws(
    () => replaceMediaTokens(items[0].token, items),
    /@@YTMD-MEDIA-2@@ found 0 time/,
  );
  assert.throws(
    () =>
      replaceMediaTokens(
        `${items[0].token}\n\n${items[0].token}\n\n${items[1].token}`,
        items,
      ),
    /@@YTMD-MEDIA-1@@ found 2 time/,
  );
  assert.throws(
    () =>
      replaceMediaTokens(`${items[1].token}\n\n${items[0].token}`, items),
    /out of order/,
  );
  assert.throws(
    () =>
      replaceMediaTokens(
        `${items[0].token}\n\n${items[1].token}\n\n@@YTMD-MEDIA-9@@`,
        items,
      ),
    /unknown media marker/,
  );
});

test("speakerInitials and applySpeakerNames only touch turn starts", () => {
  const body = [
    "G – Bonjour.",
    "",
    "M – Salut.",
    "",
    "G – Suite.",
    "",
    "Le sigle G – reste dans une phrase.",
  ].join("\n");

  assert.deepEqual(speakerInitials(body), ["G", "M"]);

  const result = applySpeakerNames(body, { G: "Gilles", M: "Marina" });
  assert.equal(
    result.body,
    [
      "Gilles – Bonjour.",
      "",
      "Marina – Salut.",
      "",
      "Gilles – Suite.",
      "",
      "Le sigle G – reste dans une phrase.",
    ].join("\n"),
  );
  assert.deepEqual(result.applied, { G: "Gilles", M: "Marina" });
});

test("parseSpeakerNames keeps only high confidence known initials", () => {
  const text = [
    "```json",
    JSON.stringify({
      speakers: [
        { initial: "G", name: "Gilles", confidence: "high" },
        { initial: "M", name: "Marina", confidence: "low" },
        { initial: "X", name: "Inconnu", confidence: "high" },
      ],
    }),
    "```",
  ].join("\n");

  assert.deepEqual(parseSpeakerNames(text, ["G", "M"]), { G: "Gilles" });
  assert.deepEqual(parseSpeakerNames("not json", ["G"]), {});
});

test("speakerNamesPrompt includes the page context and initials", () => {
  const prompt = speakerNamesPrompt({
    videoTitle: "Vidéo",
    pageTitle: "Article",
    byline: "Gilles, Marina",
    authors: ["Gilles Mitteau"],
    siteName: "STUP.MEDIA",
    body: "G – Bonjour.",
    initials: ["G", "M"],
  });

  assert.match(prompt, /Video title: Vidéo/);
  assert.match(prompt, /Page byline: Gilles, Marina/);
  assert.match(prompt, /Known authors: Gilles Mitteau/);
  assert.match(prompt, /Initials: G, M/);
  assert.equal(speakerNamesPrompt({ initials: [] }), null);
});

test("prepareHtmlSource downloads the page and its images once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ytmd-html-"));
  try {
    const job = {
      html: articleUrl,
      title: "Épisode de test",
      rawDir: dir,
    };
    const first = fakeFetch();
    const steps = [];
    const prepared = await prepareHtmlSource(job, {
      fetchImpl: first.fetchImpl,
      retryDelaysMs: [],
      onProgress: (event) => steps.push(event),
    });

    assert.equal(prepared.fetched, true);
    assert.equal(prepared.images.get(imageUrl), "image-1.png");
    assert.deepEqual(first.calls, [articleUrl, imageUrl]);
    assert.deepEqual(steps, [
      { step: "fetch", url: articleUrl },
      { step: "extract" },
      { step: "images", total: 1, cached: false },
    ]);
    assert.equal(await readFile(join(dir, "page.html"), "utf8"), fixtureHtml);
    assert.equal(
      await readFile(join(dir, "page.url"), "utf8"),
      `${articleUrl}\n`,
    );
    assert.ok(await exists(join(dir, "image-1.png")));

    const secondCalls = [];
    const cachedSteps = [];
    const second = await prepareHtmlSource(job, {
      fetchImpl: async (url) => {
        secondCalls.push(url);
        throw new Error("should not fetch");
      },
      retryDelaysMs: [],
      onProgress: (event) => cachedSteps.push(event),
    });
    assert.deepEqual(secondCalls, []);
    assert.equal(second.fetched, false);
    assert.equal(second.images.get(imageUrl), "image-1.png");
    assert.deepEqual(cachedSteps, [
      { step: "extract" },
      { step: "images", total: 1, cached: true },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("prepareHtmlSource refetches when the configured URL changes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ytmd-html-"));
  try {
    const otherUrl = "https://example.com/other";
    const job = {
      html: articleUrl,
      title: "Épisode de test",
      rawDir: dir,
    };
    const first = fakeFetch();
    await prepareHtmlSource(job, {
      fetchImpl: first.fetchImpl,
      retryDelaysMs: [],
    });

    const changed = fakeFetch({ pageUrl: otherUrl });
    const prepared = await prepareHtmlSource(
      { ...job, html: otherUrl },
      { fetchImpl: changed.fetchImpl, retryDelaysMs: [] },
    );

    assert.equal(prepared.fetched, true);
    assert.ok(changed.calls.includes(otherUrl));
    assert.equal(
      await readFile(join(dir, "page.url"), "utf8"),
      `${otherUrl}\n`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("downloadImages retries transient failures then succeeds", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ytmd-images-"));
  try {
    let calls = 0;
    const files = await downloadImages(
      [{ kind: "image", url: imageUrl, alt: "", imageIndex: 1 }],
      {
        dir,
        retryDelaysMs: [0, 0],
        fetchImpl: async () => {
          calls++;
          if (calls < 3) {
            return new Response("boom", { status: 500 });
          }
          return new Response(png, {
            status: 200,
            headers: { "content-type": "image/png" },
          });
        },
      },
    );

    assert.equal(calls, 3);
    assert.equal(files.get(imageUrl), "image-1.png");
    assert.ok(await exists(join(dir, "image-1.png")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("downloadImages fails after the retry budget", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ytmd-images-"));
  try {
    let calls = 0;
    await assert.rejects(
      () =>
        downloadImages(
          [{ kind: "image", url: imageUrl, alt: "", imageIndex: 1 }],
          {
            dir,
            retryDelaysMs: [0, 0],
            fetchImpl: async () => {
              calls++;
              return new Response("boom", { status: 500 });
            },
          },
        ),
      /HTTP 500 after 3 attempt/,
    );
    assert.equal(calls, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("fetchHtml reports HTTP errors and rejects non-HTTP URLs", async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      fetchHtml("https://example.com/missing", {
        retryDelaysMs: [0, 0],
        fetchImpl: async () => {
          calls++;
          return new Response("not found", {
            status: 404,
            headers: { "content-type": "text/plain" },
          });
        },
      }),
    /HTTP 404$/,
  );
  assert.equal(calls, 1);

  await assert.rejects(
    () => fetchHtml("ftp://example.com/article", { retryDelaysMs: [] }),
    /must be an HTTP\(S\) URL/,
  );
});

test("loadHtmlArticle reports a missing local page", async () => {
  await assert.rejects(
    () =>
      loadHtmlArticle({
        html: articleUrl,
        title: "Épisode de test",
        rawDir: "/nonexistent/ytmd-html",
      }),
    /transcript HTML not downloaded/,
  );
});

test("loadHtmlArticle rejects a page saved for another URL", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ytmd-html-"));
  try {
    const job = {
      html: articleUrl,
      title: "Épisode de test",
      rawDir: dir,
    };
    await prepareHtmlSource(job, {
      fetchImpl: fakeFetch().fetchImpl,
      retryDelaysMs: [],
    });
    await writeFile(join(dir, "page.url"), "https://example.com/other\n");

    await assert.rejects(
      () => loadHtmlArticle(job),
      /does not match https:\/\/example\.com\/article/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
