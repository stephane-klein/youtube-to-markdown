import { globSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseDocument, stringify } from "yaml";

const ORIGINS = Symbol("youtube-to-markdown origins");
const GLOB = /[*?[\]{}]/;

function readYamlFile(path) {
  let stats;
  try {
    stats = statSync(path);
  } catch (error) {
    if (error.code === "ENOENT") throw new Error(`file not found: ${path}`);
    throw error;
  }
  if (!stats.isFile()) throw new Error(`not a file: ${path}`);

  const doc = parseDocument(readFileSync(path, "utf8"), { prettyErrors: false });
  if (doc.errors.length > 0) {
    const [error] = doc.errors;
    const position = error.linePos?.[0];
    const at = position ? `:${position.line}:${position.col}` : "";
    throw new Error(`${path}${at}: ${error.message}`);
  }
  return doc;
}

function resolveIncludes(value, dir, owner) {
  const includes = value.include;
  if (includes === undefined) return [];
  if (!Array.isArray(includes)) {
    throw new Error(`${owner}: include must be a list of paths`);
  }

  const paths = [];
  for (const pattern of includes) {
    if (typeof pattern !== "string" || pattern.trim() === "") {
      throw new Error(`${owner}: include entries must be non-empty paths`);
    }
    if (!GLOB.test(pattern)) {
      paths.push(resolve(dir, pattern));
      continue;
    }
    const matches = globSync(pattern, { cwd: dir })
      .map((match) => resolve(dir, match))
      .sort();
    if (matches.length === 0) {
      throw new Error(`${owner}: no file matches include "${pattern}"`);
    }
    paths.push(...matches);
  }
  return paths;
}

function checkDuplicates(entries, entryFiles, rootPath) {
  const urls = new Map();
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object") continue;
    const { url } = entry;
    if (typeof url !== "string" || url === "") continue;
    const where = entryFiles.get(entry) ?? rootPath;
    const previous = urls.get(url);
    if (previous) {
      throw new Error(`duplicate source ${url} in ${previous} and ${where}`);
    }
    urls.set(url, where);
  }
}

function readSource(path, stack, state, { isRoot = false } = {}) {
  const absolute = resolve(path);
  if (stack.includes(absolute)) {
    throw new Error(`include cycle: ${[...stack, absolute].join(" -> ")}`);
  }
  if (state.files.has(absolute)) {
    throw new Error(`file included twice: ${absolute}`);
  }
  state.files.set(absolute, true);
  stack.push(absolute);

  const doc = readYamlFile(absolute);
  const value = doc.toJS() ?? {};
  if (isRoot) state.rootValue = value;
  const list = Array.isArray(value);
  const object = !list && typeof value === "object" && value !== null;

  if (isRoot && !object) {
    throw new Error(`${absolute}: the configuration must be a mapping`);
  }
  if (!isRoot && !list && !object) {
    throw new Error(
      `${absolute}: the file must hold a list of sources or a mapping with feed`,
    );
  }
  if (!isRoot && object) {
    const unknown = Object.keys(value).filter(
      (key) => key !== "include" && key !== "feed",
    );
    if (unknown.length > 0) {
      throw new Error(
        `${absolute}: an included file may only hold feed and include ` +
          `(found: ${unknown.join(", ")})`,
      );
    }
  }

  const entries = [];
  if (object) {
    for (const child of resolveIncludes(value, dirname(absolute), absolute)) {
      try {
        entries.push(...readSource(child, stack, state));
      } catch (error) {
        throw new Error(`${absolute}: ${error.message}`, { cause: error });
      }
    }
  }

  const inline = list ? value : object ? (value.feed ?? []) : [];
  if (!Array.isArray(inline)) {
    throw new Error(`${absolute}: feed must be a list of sources`);
  }
  for (const entry of inline) {
    if (
      entry !== null &&
      typeof entry === "object" &&
      entry.include !== undefined &&
      !entry.url
    ) {
      throw new Error(
        `${absolute}: include paths belong next to feed, not inside a source`,
      );
    }
  }

  const nodes = inline.map((_, index) => (list ? [index] : ["feed", index]));
  state.records.push({ path: absolute, doc, entries: inline, nodes });
  for (const entry of inline) {
    if (entry !== null && typeof entry === "object") {
      state.entryFiles.set(entry, absolute);
    }
  }

  stack.pop();
  entries.push(...inline);
  return entries;
}

export function loadConfig(path) {
  const rootPath = resolve(path);
  const state = { files: new Map(), records: [], entryFiles: new Map() };
  const entries = readSource(rootPath, [], state, { isRoot: true });
  const config = state.rootValue;
  config.feed = entries;
  checkDuplicates(entries, state.entryFiles, rootPath);
  Object.defineProperty(config, ORIGINS, {
    value: { records: state.records },
    enumerable: false,
  });
  return config;
}

export function configFiles(config) {
  return (config?.[ORIGINS]?.records ?? []).map((record) => record.path);
}

function plain(value) {
  if (value === null || typeof value !== "object") return value;
  return typeof value.toJSON === "function" ? value.toJSON() : value;
}

function patchEntry(doc, nodePath, entry) {
  let changed = false;

  if (
    entry.videos !== undefined &&
    !isDeepStrictEqual(
      plain(doc.getIn([...nodePath, "videos"])),
      entry.videos,
    )
  ) {
    doc.setIn([...nodePath, "videos"], entry.videos);
    changed = true;
  }

  const title = doc.getIn([...nodePath, "title"]);
  if ((title === undefined || title === "") && entry.title !== undefined) {
    doc.setIn([...nodePath, "title"], entry.title);
    changed = true;
  }

  return changed;
}

export function saveConfig(path, config) {
  const records = config?.[ORIGINS]?.records;
  if (!records) {
    writeFileSync(path, stringify(config, { lineWidth: 0 }));
    return;
  }

  for (const record of records) {
    let changed = false;
    record.entries.forEach((entry, index) => {
      if (entry !== null && typeof entry === "object") {
        changed = patchEntry(record.doc, record.nodes[index], entry) || changed;
      }
    });
    if (changed) {
      writeFileSync(record.path, stringify(record.doc, { lineWidth: 0 }));
    }
  }
}

const YAML_KEYS = {
  model: "model_id",
  endpoint: "openaiapi_endpoint",
  apiKey: "api_key",
  session: "x_opencode_session",
  concurrency: "concurrency",
  ytdlpConcurrency: "ytdlp_concurrency",
  retryDelays: "retry_delays",
  maxOutputTokens: "max_output_tokens",
  chunkTargetTokens: "chunk_target_tokens",
  reasoning: "reasoning",
  timecodes: "timecodes",
  timecodeInterval: "timecode_interval",
};

export function settingsFromConfig(config) {
  return Object.fromEntries(
    Object.entries(YAML_KEYS)
      .map(([key, yamlKey]) => [key, config[yamlKey]])
      .filter(([, value]) => value !== undefined),
  );
}

const ENV = {
  config: "YT_TO_MD_CONFIG",
  model: "YT_TO_MD_MODEL_ID",
  endpoint: "YT_TO_MD_OPENAIAPI_ENDPOINT",
  apiKey: "YT_TO_MD_API_KEY",
  session: "YT_TO_MD_X_OPENCODE_SESSION",
  concurrency: "YT_TO_MD_CONCURRENCY",
  ytdlpConcurrency: "YT_TO_MD_YTDLP_CONCURRENCY",
  retryDelays: "YT_TO_MD_RETRY_DELAYS",
  maxOutputTokens: "YT_TO_MD_MAX_OUTPUT_TOKENS",
  chunkTargetTokens: "YT_TO_MD_CHUNK_TARGET_TOKENS",
  reasoning: "YT_TO_MD_REASONING",
  timecodes: "YT_TO_MD_TIMECODES",
  timecodeInterval: "YT_TO_MD_TIMECODE_INTERVAL",
  debugLlm: "YT_TO_MD_DEBUG_LLM",
  contentsPath: "YT_TO_MD_CONTENTS_PATH",
};

export function resolveContentsDir({ configDir, override, config = {} }) {
  return resolve(configDir, override ?? config.contents_path ?? "contents");
}

export function loadEnv(env = process.env) {
  return Object.fromEntries(
    Object.entries(ENV)
      .map(([key, name]) => [key, env[name]])
      .filter(([, value]) => value !== undefined),
  );
}
