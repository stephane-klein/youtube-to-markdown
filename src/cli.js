#!/usr/bin/env node

import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import {
  loadConfig,
  loadEnv,
  resolveContentsDir,
  settingsFromConfig,
} from "./config.js";
import { runAddTimecodes } from "./add-timecodes.js";
import { runExtract } from "./extract-video-metadata.js";
import { runDownloadVtt } from "./download-vtt.js";
import { runGenerateMarkdown } from "./generate-markdown.js";
import { runLabelSpeakers } from "./label-speakers.js";
import { runMarkdownStats } from "./markdown-stats.js";
import { runReorganize } from "./organize-files.js";
import { runDoctor } from "./doctor.js";
import { parseLimit, parseVideoIds } from "./selection.js";

const { version } = createRequire(import.meta.url)("../package.json");

const SETTING_KEYS = [
  "model",
  "endpoint",
  "apiKey",
  "session",
  "concurrency",
  "ytdlpConcurrency",
  "retryDelays",
  "maxOutputTokens",
  "chunkTargetTokens",
  "reasoning",
  "timecodes",
  "timecodeInterval",
];

const timecodesEnabled = (value) => {
  if (value === undefined || value === null || value === "") return true;
  return !/^(0|false|no|off)$/i.test(`${value}`);
};

const handle = (run) => async (argv) => {
  try {
    await run(argv);
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exitCode = 1;
  }
};

const config = {
  describe: "Path to the YAML configuration file",
  type: "string",
  default: "youtube_to_markdown.yaml",
};

const project = (argv) => {
  const yaml = loadConfig(argv.config);
  const settings = { ...settingsFromConfig(yaml) };
  for (const key of SETTING_KEYS) {
    if (argv[key] !== undefined) settings[key] = argv[key];
  }
  const configDir = dirname(resolve(argv.config));
  const dir = resolveContentsDir({
    configDir,
    override: argv.contentsPath,
    config: yaml,
  });
  return {
    path: argv.config,
    config: yaml,
    feed: yaml.feed ?? [],
    settings,
    dir,
    configDir,
  };
};

const cli = yargs(hideBin(process.argv))
  .scriptName("")
  .usage("youtube-to-markdown <command>")
  .config(loadEnv())
  .option("config", config)
  .option("contents-path", {
    describe:
      "Directory that holds the transcripts and generated Markdown " +
      "(default: contents_path in the configuration, then contents)",
    type: "string",
  })
  .command(
    "extract-video-metadata",
    "Fetch the videos of each feed source (channel or playlist) from YouTube into the configuration file",
    (yargs) =>
      yargs
        .option("force-dates", {
          describe:
            "Fetch every upload date and duration again, ignoring the known ones",
          type: "boolean",
          default: false,
        }),
    handle(async (argv) => {
      const { path, config: yaml } = project(argv);
      await runExtract({ path, config: yaml, forceDates: argv.forceDates });
    }),
  )
  .command(
    "download-vtt",
    "Download the VTT transcripts of the marked videos",
    () => {},
    handle(async (argv) => {
      const { feed, dir } = project(argv);
      await runDownloadVtt({ feed, dir });
    }),
  )
  .command(
    "generate-markdown",
    "Turn the VTT, PDF or HTML transcripts into Markdown prose with an LLM",
    (yargs) =>
      yargs
        .option("model", {
          describe: "LLM model id (default: model_id in the configuration)",
          type: "string",
        })
        .option("endpoint", {
          describe: "OpenAI-compatible chat completions endpoint",
          type: "string",
        })
        .option("api-key", {
          describe: "API key (defaults to OPENAI_API_KEY)",
          type: "string",
        })
        .option("session", {
          describe: "Value of the X-OpenCode-Session header",
          type: "string",
        })
        .option("concurrency", {
          describe: "Maximum number of concurrent LLM calls (default: 6)",
          type: "number",
        })
        .option("ytdlp-concurrency", {
          describe: "Maximum number of concurrent transcript downloads (default: 2)",
          type: "number",
        })
        .option("retry-delays", {
          describe: "Comma-separated retry delays in seconds (default: 10,30,60)",
          type: "string",
        })
        .option("max-output-tokens", {
          describe: "Override the computed output token budget",
          type: "number",
        })
        .option("chunk-target-tokens", {
          describe: "Target input tokens per chunk when a transcript is split (default: 8000)",
          type: "number",
        })
        .option("reasoning", {
          describe: "Reasoning effort: provider-default, none, minimal, low, medium, high or xhigh (default: low)",
          type: "string",
        })
        .option("timecodes", {
          describe:
            "Add a timecode to each generated paragraph (default: true)",
          type: "boolean",
        })
        .option("timecode-interval", {
          describe:
            "Minimum number of seconds between two timecodes (default: 0)",
          type: "number",
        })
        .option("video", {
          describe:
            "YouTube video URL or id; repeat for several videos",
          type: "string",
          array: true,
        })
        .option("limit", {
          describe: "Maximum number of Markdown files to process",
          type: "number",
        })
        .option("list", {
          describe:
            "Show the selected videos and exit before any LLM call",
          type: "boolean",
          default: false,
        })
        .option("debug-llm", {
          describe: "Print LLM request and response diagnostics",
          type: "boolean",
          default: false,
        })
        .option("force", {
          describe: "Regenerate every Markdown file",
          type: "boolean",
          default: false,
        })
        .option("frontmatter-only", {
          describe:
            "Update the video duration in the frontmatter of existing " +
            "Markdown files without calling the LLM",
          type: "boolean",
          default: false,
        })
        .option("label-uncertain", {
          describe: "Label files whose dialogue detection is inconclusive",
          type: "boolean",
          default: false,
        }),
    handle(async (argv) => {
      const { feed, settings, dir, configDir } = project(argv);
      const videoIds = parseVideoIds(argv.video);
      const limit = parseLimit(argv.limit);
      const selected = videoIds.length > 0 || Number.isFinite(limit);
      const generated = await runGenerateMarkdown({
        feed,
        ...settings,
        dir,
        configDir,
        videoIds,
        limit,
        list: argv.list,
        force: argv.force,
        labelUncertain: argv.labelUncertain,
        debugLlm: argv.debugLlm,
        frontmatterOnly: argv.frontmatterOnly,
      });
      if (argv.list || argv.frontmatterOnly) return;
      const generatedJobs = generated?.written ?? [];
      const labeled =
        selected && generatedJobs.length === 0
          ? { written: [] }
          : await runLabelSpeakers({
              feed,
              ...settings,
              dir,
              jobs: selected ? generatedJobs : null,
              force: argv.force,
              labelUncertain: argv.labelUncertain,
              debugLlm: argv.debugLlm,
            });
      const written = [...(generated?.written ?? []), ...(labeled?.written ?? [])];
      if (!timecodesEnabled(settings.timecodes) || written.length === 0) return;
      await runAddTimecodes({
        jobs: written,
        dir,
        interval: settings.timecodeInterval,
      });
    }),
  )
  .command(
    "label-speakers",
    "Add speaker labels to dialogue Markdown files",
    (yargs) =>
      yargs
        .option("model", {
          describe: "LLM model id (default: model_id in the configuration)",
          type: "string",
        })
        .option("endpoint", {
          describe: "OpenAI-compatible chat completions endpoint",
          type: "string",
        })
        .option("api-key", {
          describe: "API key (defaults to OPENAI_API_KEY)",
          type: "string",
        })
        .option("session", {
          describe: "Value of the X-OpenCode-Session header",
          type: "string",
        })
        .option("concurrency", {
          describe: "Maximum number of concurrent LLM calls (default: 6)",
          type: "number",
        })
        .option("retry-delays", {
          describe: "Comma-separated retry delays in seconds (default: 10,30,60)",
          type: "string",
        })
        .option("max-output-tokens", {
          describe: "Override the computed output token budget",
          type: "number",
        })
        .option("reasoning", {
          describe: "Reasoning effort: provider-default, none, minimal, low, medium, high or xhigh (default: low)",
          type: "string",
        })
        .option("timecodes", {
          describe:
            "Add a timecode to each paragraph of the labelled files (default: true)",
          type: "boolean",
        })
        .option("timecode-interval", {
          describe:
            "Minimum number of seconds between two timecodes (default: 0)",
          type: "number",
        })
        .option("video", {
          describe:
            "YouTube video URL or id; repeat for several videos",
          type: "string",
          array: true,
        })
        .option("limit", {
          describe: "Maximum number of Markdown files to process",
          type: "number",
        })
        .option("debug-llm", {
          describe: "Print LLM request and response diagnostics",
          type: "boolean",
          default: false,
        })
        .option("force", {
          describe: "Regenerate every labelled file",
          type: "boolean",
          default: false,
        })
        .option("label-uncertain", {
          describe: "Label files whose dialogue detection is inconclusive",
          type: "boolean",
          default: false,
        })
        .option("dry-run", {
          describe: "Show the files that would be labelled without calling the LLM",
          type: "boolean",
          default: false,
        }),
    handle(async (argv) => {
      const { feed, settings, dir } = project(argv);
      const labeled = await runLabelSpeakers({
        feed,
        ...settings,
        dir,
        videoIds: parseVideoIds(argv.video),
        limit: parseLimit(argv.limit),
        force: argv.force,
        labelUncertain: argv.labelUncertain,
        debugLlm: argv.debugLlm,
        dryRun: argv.dryRun,
      });
      const written = labeled?.written ?? [];
      if (!timecodesEnabled(settings.timecodes) || written.length === 0) return;
      await runAddTimecodes({
        jobs: written,
        dir,
        interval: settings.timecodeInterval,
      });
    }),
  )
  .command(
    "markdown-stats",
    "Report global tokens, cost and time from the Markdown frontmatter",
    () => {},
    handle(async (argv) => {
      const { dir } = project(argv);
      await runMarkdownStats({ dir });
    }),
  )
  .command(
    "reorganize",
    "Move the transcripts and Markdown into their folder_slug folders",
    (yargs) =>
      yargs.option("dry-run", {
        describe: "Show the moves without doing them",
        type: "boolean",
        default: false,
      }),
    handle(async (argv) => {
      const { feed, dir } = project(argv);
      await runReorganize({ feed, dir, dryRun: argv.dryRun });
    }),
  )
  .command(
    "add-timecodes",
    "Add a timecode to each paragraph of the generated Markdown",
    (yargs) =>
      yargs
        .option("timecode-interval", {
          describe:
            "Minimum number of seconds between two timecodes (default: 0)",
          type: "number",
        })
        .option("video", {
          describe:
            "YouTube video URL or id; repeat for several videos",
          type: "string",
          array: true,
        })
        .option("limit", {
          describe: "Maximum number of Markdown files to process",
          type: "number",
        })
        .option("dry-run", {
          describe: "Show the files that would change without writing",
          type: "boolean",
          default: false,
        }),
    handle(async (argv) => {
      const { feed, dir, settings } = project(argv);
      await runAddTimecodes({
        feed,
        dir,
        videoIds: parseVideoIds(argv.video),
        limit: parseLimit(argv.limit),
        interval: settings.timecodeInterval,
        dryRun: argv.dryRun,
      });
    }),
  )
  .command(
    "doctor",
    "Check the runtime dependencies and the LLM access",
    (yargs) =>
      yargs
        .option("model", {
          describe: "LLM model id to test (default: model_id in the configuration)",
          type: "string",
        })
        .option("endpoint", {
          describe: "OpenAI-compatible chat completions endpoint to test",
          type: "string",
        })
        .option("api-key", {
          describe: "API key to test (defaults to OPENAI_API_KEY)",
          type: "string",
        })
        .option("session", {
          describe: "Value of the X-OpenCode-Session header",
          type: "string",
        })
        .option("reasoning", {
          describe: "Reasoning effort to test (default: low)",
          type: "string",
        })
        .option("llm", {
          describe: "Run a minimal LLM request to test the API access",
          type: "boolean",
          default: true,
        })
        .option("timeout", {
          describe: "Timeout in seconds for the LLM request (default: 30)",
          type: "number",
          default: 30,
        }),
    handle(async (argv) => {
      await runDoctor({
        configPath: argv.config,
        contentsPath: argv.contentsPath,
        overrides: {
          model: argv.model,
          endpoint: argv.endpoint,
          apiKey: argv.apiKey,
          session: argv.session,
          reasoning: argv.reasoning,
        },
        llm: argv.llm,
        timeoutMs: argv.timeout * 1000,
      });
    }),
  )
  .command(
    "completion",
    "Generate a shell completion script for bash or zsh",
    () => {},
    () => cli.showCompletionScript("youtube-to-markdown", "completion"),
  )
  .demandCommand(
    1,
    "Use one of the available commands, or run `youtube-to-markdown doctor` " +
      "first.",
  )
  .strictCommands()
  .recommendCommands()
  .version(version)
  .help();

cli.parse();
