import assert from "node:assert/strict";
import test from "node:test";
import {
  etaLabel,
  formatClock,
  formatDuration,
  formatSpan,
  progressLine,
  progressStats,
} from "../src/progress.js";

test("formatDuration switches between milliseconds, seconds, minutes and hours", () => {
  assert.equal(formatDuration(0), "0ms");
  assert.equal(formatDuration(850), "850ms");
  assert.equal(formatDuration(1200), "1.2s");
  assert.equal(formatDuration(125000), "2m 05s");
  assert.equal(formatDuration(3780000), "1h 03m");
});

test("formatClock writes a local time with two digits", () => {
  assert.equal(formatClock(new Date(2026, 11, 2, 9, 5, 7)), "09:05:07");
  assert.equal(formatClock(new Date(2026, 11, 2, 23, 59, 0)), "23:59:00");
});

test("formatSpan writes the start, the end and the duration", () => {
  assert.equal(
    formatSpan(
      new Date(2026, 11, 2, 10, 31, 12),
      new Date(2026, 11, 2, 10, 33, 53),
      161400,
    ),
    "10:31:12→10:33:53 (161.4s)",
  );
});

test("progressStats extrapolates the remaining time linearly", () => {
  assert.deepEqual(
    progressStats({ done: 50, total: 200, startedAt: 0, now: 10000 }),
    { elapsed: 10000, eta: 30000 },
  );
  assert.deepEqual(
    progressStats({ done: 200, total: 200, startedAt: 0, now: 10000 }),
    { elapsed: 10000, eta: 0 },
  );
  assert.deepEqual(
    progressStats({ done: 0, total: 200, startedAt: 0, now: 10000 }),
    { elapsed: 10000, eta: null },
  );
});

test("etaLabel waits for the first full batch", () => {
  assert.equal(
    etaLabel({
      done: 5,
      total: 147,
      startedAt: 0,
      concurrency: 6,
      now: 100000,
    }),
    "",
  );
});

test("etaLabel estimates the remaining time after the first batch", () => {
  assert.equal(
    etaLabel({
      done: 6,
      total: 147,
      startedAt: 0,
      concurrency: 6,
      now: 100000,
    }),
    "~39m 10s left",
  );
});

test("etaLabel hides the estimate when the work is done", () => {
  assert.equal(
    etaLabel({
      done: 147,
      total: 147,
      startedAt: 0,
      concurrency: 6,
      now: 3000000,
    }),
    "",
  );
  assert.equal(
    etaLabel({
      done: 1,
      total: 1,
      startedAt: 0,
      concurrency: 6,
      now: 100000,
    }),
    "",
  );
});

test("progressLine reports the elapsed time and the remaining time", () => {
  assert.equal(
    progressLine({
      label: "exact dates",
      done: 50,
      total: 200,
      startedAt: 0,
      now: 10000,
    }),
    "  exact dates 50/200  10.0s elapsed  ~30.0s left",
  );
  assert.equal(
    progressLine({
      label: "exact dates",
      done: 200,
      total: 200,
      startedAt: 0,
      now: 10000,
    }),
    "  exact dates 200/200  10.0s elapsed",
  );
});
