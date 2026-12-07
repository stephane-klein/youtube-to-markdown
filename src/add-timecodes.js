import { readFile, writeFile } from "node:fs/promises";
import { relative } from "node:path";
import { Listr, ListrLogger, ProcessOutput } from "listr2";
import { hardWrap } from "./generate-markdown.js";
import { addTimecodesToMarkdown, buildTimeline } from "./timecodes.js";
import { DEFAULT_DIR, exists, videoJobs } from "./vtt.js";

function rendererOptions() {
  return {
    logger: new ListrLogger({
      processOutput: new ProcessOutput(process.stderr, process.stderr),
    }),
    showErrorMessage: true,
    collapseErrors: false,
    collapseSkips: false,
    icon: {
      SKIPPED: "–",
      SKIPPED_WITH_COLLAPSE: "–",
      SKIPPED_WITHOUT_COLLAPSE: "–",
    },
    color: {
      SKIPPED: (message) => message,
      SKIPPED_WITH_COLLAPSE: (message) => message,
      SKIPPED_WITHOUT_COLLAPSE: (message) => message,
    },
  };
}

function jobsFromFeed(feed, dir) {
  const jobs = [];
  for (const channel of feed ?? []) {
    for (const video of channel.videos ?? []) {
      for (const job of videoJobs(video, dir, channel.folder_slug)) {
        if (job.generate) jobs.push(job);
      }
    }
  }
  return jobs;
}

export async function runAddTimecodes({
  feed = [],
  jobs = null,
  dir = DEFAULT_DIR,
  interval = 0,
  dryRun = false,
} = {}) {
  const selected = [];
  const seen = new Set();
  for (const job of jobs ?? jobsFromFeed(feed, dir)) {
    if (!job || typeof job.base !== "string" || seen.has(job.base)) continue;
    seen.add(job.base);
    selected.push(job);
  }

  const gap = Math.max(0, Number(interval) || 0);
  const stats = {
    updated: 0,
    unchanged: 0,
    skipped: 0,
    errors: 0,
    failures: [],
  };

  const task = {
    title: "Add timecodes",
    rendererOptions: { outputBar: 20, persistentOutput: true },
    task: async (_ctx, task) => {
      if (selected.length === 0) {
        task.skip("no markdown");
        return;
      }

      let done = 0;
      for (const job of selected) {
        const flat = `${job.base}.md`;
        const flatName = relative(dir, flat);

        try {
          if (job.source && job.source !== "vtt") {
            stats.skipped++;
            task.output = `skipped (source ${job.source})  ${flatName}`;
            continue;
          }
          if (!(await exists(job.vtt))) {
            stats.skipped++;
            task.output = `skipped (no transcript)  ${flatName}`;
            continue;
          }

          const files = [];
          for (const file of [flat, `${job.base}.dialogue.md`]) {
            if (await exists(file)) files.push(file);
          }
          if (files.length === 0) {
            stats.skipped++;
            continue;
          }

          const timeline = buildTimeline(await readFile(job.vtt, "utf8"));
          for (const file of files) {
            const name = relative(dir, file);
            const source = await readFile(file, "utf8");
            const result = addTimecodesToMarkdown(source, {
              timeline,
              interval: gap,
              wrap: hardWrap,
            });

            if (!result.changed) {
              stats.unchanged++;
              continue;
            }

            if (dryRun) {
              stats.updated++;
              task.output =
                `would update  ${name}  (${result.added} timecode(s))`;
              continue;
            }

            await writeFile(file, result.content);
            stats.updated++;
            task.output = `updated  ${name}  (${result.added} timecode(s))`;
          }
        } catch (error) {
          stats.errors++;
          stats.failures.push({ name: flatName, reason: error.message });
          task.output = `error (${error.message})  ${flatName}`;
        } finally {
          done++;
          task.title = `Add timecodes (${done}/${selected.length})`;
        }
      }
    },
  };

  const options = rendererOptions();
  await new Listr([task], {
    exitOnError: false,
    rendererOptions: options,
    fallbackRenderer: "simple",
    fallbackRendererOptions: options,
  }).run();

  console.error(
    `summary: ${
      dryRun ? `${stats.updated} would be updated` : `${stats.updated} updated`
    }, ${stats.unchanged} unchanged, ${stats.skipped} skipped, ${stats.errors} error`,
  );

  if (stats.failures.length > 0) {
    console.error("\nfailures:");
    for (const failure of stats.failures) {
      console.error(`  - ${failure.name}: ${failure.reason}`);
    }
  }

  if (stats.errors > 0) process.exitCode = 1;
}
