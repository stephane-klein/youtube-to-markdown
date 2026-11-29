import assert from "node:assert/strict";
import test from "node:test";
import { videoJobs } from "../src/vtt.js";

const video = (overrides = {}) => ({
  url: "https://www.youtube.com/watch?v=test",
  date: "2026-10-18",
  title: "17 octobre : Macron joue le pourrissement",
  download_vtt: { fr: true },
  ...overrides,
});

test("videoJobs exposes dialogue settings and the labelled path", () => {
  const [job] = videoJobs(
    video({ dialogue: true, speakers: ["Journaliste"] }),
    "/contents",
    "jean-luc-melenchon",
  );
  assert.equal(job.dialogue, true);
  assert.deepEqual(job.speakers, ["Journaliste"]);
  assert.equal(
    job.labeled,
    "/contents/jean-luc-melenchon/2026-10-18_17-octobre-macron-joue-le-pourrissement.fr.dialogue.md",
  );
});

test("videoJobs rejects an invalid dialogue flag", () => {
  assert.throws(
    () => videoJobs(video({ dialogue: "yes" }), "/contents"),
    /dialogue must be a boolean/,
  );
});

test("videoJobs rejects invalid speakers", () => {
  assert.throws(
    () => videoJobs(video({ speakers: "Journaliste" }), "/contents"),
    /speakers must be an array/,
  );
});

test("videoJobs builds a PDF-only job", () => {
  const [job] = videoJobs(
    video({
      download_vtt: undefined,
      generate_markdown: { fr: true },
      transcript_pdf: { fr: "raws/test.pdf" },
    }),
    "/contents",
  );
  assert.equal(job.source, "pdf");
  assert.equal(job.pdf, "raws/test.pdf");
  assert.equal(job.downloadVtt, false);
  assert.equal(job.generate, true);
  assert.equal(
    job.base,
    "/contents/2026-10-18_17-octobre-macron-joue-le-pourrissement.fr",
  );
});

test("videoJobs does not generate a PDF without generate_markdown", () => {
  const [job] = videoJobs(
    video({
      download_vtt: undefined,
      transcript_pdf: { fr: "raws/test.pdf" },
    }),
    "/contents",
  );
  assert.equal(job.source, "pdf");
  assert.equal(job.generate, false);
});

test("videoJobs gives the PDF precedence for the same language", () => {
  const [job] = videoJobs(
    video({
      download_vtt: { fr: true },
      generate_markdown: { fr: true },
      transcript_pdf: { fr: "raws/test.pdf" },
    }),
    "/contents",
  );
  assert.equal(job.source, "pdf");
  assert.equal(job.pdf, "raws/test.pdf");
  assert.equal(job.downloadVtt, true);
});

test("videoJobs computes generate per language", () => {
  const jobs = videoJobs(
    video({
      download_vtt: { fr: true, en: true },
      generate_markdown: { fr: true },
    }),
    "/contents",
  );
  assert.deepEqual(
    jobs.map((job) => [job.lang, job.generate]),
    [
      ["fr", true],
      ["en", false],
    ],
  );
});

test("videoJobs builds an HTML-only job", () => {
  const [job] = videoJobs(
    video({
      download_vtt: undefined,
      generate_markdown: { fr: true },
      transcript_html: { fr: "https://example.com/article" },
    }),
    "/contents",
  );
  assert.equal(job.source, "html");
  assert.equal(job.html, "https://example.com/article");
  assert.equal(job.pdf, null);
  assert.equal(job.downloadVtt, false);
  assert.equal(job.generate, true);
  assert.equal(
    job.name,
    "2026-10-18_17-octobre-macron-joue-le-pourrissement.fr",
  );
});

test("videoJobs keeps the VTT auxiliary for an HTML source", () => {
  const [job] = videoJobs(
    video({
      download_vtt: { fr: true },
      generate_markdown: { fr: true },
      transcript_html: { fr: "https://example.com/article" },
    }),
    "/contents",
  );
  assert.equal(job.source, "html");
  assert.equal(job.downloadVtt, true);
});

test("videoJobs rejects PDF and HTML for the same language", () => {
  assert.throws(
    () =>
      videoJobs(
        video({
          generate_markdown: { fr: true },
          transcript_pdf: { fr: "raws/test.pdf" },
          transcript_html: { fr: "https://example.com/article" },
        }),
        "/contents",
      ),
    /transcript_pdf and transcript_html are both set for fr/,
  );
});

test("videoJobs accepts PDF for one language and HTML for another", () => {
  const jobs = videoJobs(
    video({
      generate_markdown: { fr: true, en: true },
      transcript_pdf: { fr: "raws/test.pdf" },
      transcript_html: { en: "https://example.com/article" },
    }),
    "/contents",
  );
  assert.deepEqual(
    jobs.map((job) => [job.lang, job.source]),
    [
      ["fr", "pdf"],
      ["en", "html"],
    ],
  );
});

test("videoJobs rejects an invalid transcript_html value", () => {
  assert.throws(
    () => videoJobs(video({ transcript_html: "https://example.com" }), "/contents"),
    /transcript_html must be an object/,
  );
  assert.throws(
    () => videoJobs(video({ transcript_html: { fr: true } }), "/contents"),
    /transcript_html.fr must be an HTTP\(S\) URL/,
  );
  assert.throws(
    () => videoJobs(video({ transcript_html: { fr: "ftp://example.com" } }), "/contents"),
    /transcript_html.fr must be an HTTP\(S\) URL/,
  );
});

test("videoJobs normalizes speaker_names", () => {
  const [job] = videoJobs(
    video({
      transcript_html: { fr: "https://example.com/article" },
      speaker_names: { G: "Gilles", m: "Marina" },
    }),
    "/contents",
  );
  assert.deepEqual(job.speakerNames, { G: "Gilles", M: "Marina" });
});

test("videoJobs rejects invalid speaker_names", () => {
  assert.throws(
    () => videoJobs(video({ speaker_names: ["Gilles"] }), "/contents"),
    /speaker_names must be an object/,
  );
  assert.throws(
    () => videoJobs(video({ speaker_names: { "G!": "Gilles" } }), "/contents"),
    /speaker_names key must be 1 to 4 letters/,
  );
  assert.throws(
    () => videoJobs(video({ speaker_names: { G: " " } }), "/contents"),
    /speaker_names.G must be a non-empty name/,
  );
});

test("videoJobs rejects an invalid transcript_pdf path", () => {
  assert.throws(
    () => videoJobs(video({ transcript_pdf: { fr: true } }), "/contents"),
    /transcript_pdf.fr must be a non-empty path/,
  );
});

test("videoJobs rejects a transcript_pdf that is not an object", () => {
  assert.throws(
    () => videoJobs(video({ transcript_pdf: "raws/test.pdf" }), "/contents"),
    /transcript_pdf must be an object/,
  );
});
