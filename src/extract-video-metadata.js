import { saveConfig } from "./config.js";
import { formatDuration, progressLine } from "./progress.js";
import { runYtDlp } from "./ytdlp.js";

const DATE_CHUNK = 50;

const count = (value, word) => `${value} ${word}${value === 1 ? "" : "s"}`;

const toIso = (raw) =>
  /^\d{8}$/.test(raw)
    ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
    : "";

const toSeconds = (raw) => {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
};

export function parseMetadataLine(line) {
  const [id, rawDate, rawDuration] = line.split("|");
  return {
    id: id ?? "",
    date: toIso(rawDate ?? ""),
    duration: toSeconds(rawDuration),
  };
}

async function ytDlp(args, { allowFailure = false, stderr = "inherit" } = {}) {
  const { stdout } = await runYtDlp(args, { stderr, allowFailure });
  return stdout;
}

async function channelIdOf(channelUrl) {
  const out = await ytDlp([
    "--flat-playlist",
    "--playlist-end",
    "1",
    "-O",
    "%(playlist_channel_id)s",
    channelUrl,
  ]);
  const channelId = out.split("\n").map((line) => line.trim()).filter(Boolean)[0];

  if (!channelId?.startsWith("UC")) {
    throw new Error(`ID de chaîne introuvable pour ${channelUrl}`);
  }

  return channelId;
}

const uploadsPlaylistUrl = (channelId) =>
  `https://www.youtube.com/playlist?list=UU${channelId.slice(2)}`;

const shortsPlaylistUrl = (channelId) =>
  `https://www.youtube.com/playlist?list=UUSH${channelId.slice(2)}`;

const isPlaylistUrl = (url) => {
  try {
    return new URL(url).pathname === "/playlist";
  } catch {
    return false;
  }
};

async function listEntries(playlistUrl, lang) {
  const args = [
    "--flat-playlist",
    "-O",
    '{"id": %(id)j, "titre": %(title)j, "url": %(webpage_url)j, "playlist": %(playlist_title)j, "index": %(playlist_index)j, "duration": %(duration|0)j, "channel": "%(channel_id)s"}',
    "--extractor-args",
    `youtube:lang=${lang}`,
  ];
  args.push(playlistUrl);

  const out = await ytDlp(args);
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const videoId = (url) =>
  /[?&]v=([\w-]+)/.exec(url)?.[1] ??
  /\/shorts\/([\w-]+)/.exec(url)?.[1] ??
  url;

const isShortUrl = (url) =>
  typeof url === "string" && url.includes("/shorts/");

export const isShort = (url, shortIds) =>
  isShortUrl(url) || shortIds.has(videoId(url));

async function fetchShortIds(channelId, cache) {
  if (cache.has(channelId)) return cache.get(channelId);

  const out = await ytDlp(
    ["--flat-playlist", "-O", "%(id)s", shortsPlaylistUrl(channelId)],
    { allowFailure: true, stderr: "ignore" },
  );
  const ids = new Set(
    out.split("\n").map((line) => line.trim()).filter(Boolean),
  );
  cache.set(channelId, ids);
  return ids;
}

async function fetchExactMetadata(urls) {
  const metadata = new Map();
  const startedAt = performance.now();

  for (let i = 0; i < urls.length; i += DATE_CHUNK) {
    const chunk = urls.slice(i, i + DATE_CHUNK);
    const out = await ytDlp(
      [
        "--skip-download",
        "--no-playlist",
        "--ignore-errors",
        "--print",
        "%(id)s|%(upload_date)s|%(duration)s",
        ...chunk,
      ],
      { allowFailure: true },
    );

    for (const line of out.split("\n").filter(Boolean)) {
      const { id, date, duration } = parseMetadataLine(line);
      if (id && (date || duration !== undefined)) {
        metadata.set(id, { date, duration });
      }
    }

    console.error(
      progressLine({
        label: "exact metadata",
        done: Math.min(i + DATE_CHUNK, urls.length),
        total: urls.length,
        startedAt,
      }),
    );
  }

  return metadata;
}

async function fetchVideos(sourceUrl, knownMetadata, shortsCache) {
  const playlist = isPlaylistUrl(sourceUrl);
  const channelId = playlist ? "" : await channelIdOf(sourceUrl);
  const playlistUrl = playlist ? sourceUrl : uploadsPlaylistUrl(channelId);
  const en = await listEntries(playlistUrl, "en");
  const fr = await listEntries(playlistUrl, "fr");
  const frTitles = new Map(fr.map((entry) => [entry.url, entry.titre]));

  const channelIds = new Set(
    en
      .map((entry) => entry.channel)
      .filter((id) => typeof id === "string" && id.startsWith("UC")),
  );
  if (channelId) channelIds.add(channelId);

  const shortSets = await Promise.all(
    [...channelIds].map((id) => fetchShortIds(id, shortsCache)),
  );
  const shortIds = new Set(shortSets.flatMap((ids) => [...ids]));

  const videos = en
    .filter((entry) => !isShort(entry.url, shortIds))
    .map((entry) => {
      const enTitle = entry.titre.trim();
      const frTitle = (frTitles.get(entry.url) ?? enTitle).trim();
      const video = {
        title:
          frTitle && enTitle && frTitle !== enTitle
            ? { fr: frTitle, en: enTitle }
            : { fr: frTitle || enTitle },
        url: entry.url,
      };
      if (Number.isFinite(entry.duration) && entry.duration > 0) {
        video.duration = Math.round(entry.duration);
      }
      if (playlist && Number.isInteger(entry.index)) video.index = entry.index;
      return video;
    });

  const skipped = en.length - videos.length;
  if (skipped > 0) console.error(`  ${count(skipped, "short")} skipped`);

  const missing = videos
    .filter((video) => {
      const previous = knownMetadata.get(videoId(video.url));
      const duration = previous?.duration ?? video.duration;
      return !previous?.date || duration === undefined;
    })
    .map((video) => video.url);
  const fetched = await fetchExactMetadata(missing);

  for (const video of videos) {
    const id = videoId(video.url);
    const previous = knownMetadata.get(id);
    const fresh = fetched.get(id);
    video.date = previous?.date || fresh?.date || "";
    video.duration = previous?.duration ?? fresh?.duration ?? video.duration;
  }

  const ordered = playlist
    ? [...videos].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    : [...videos].reverse();

  return {
    title: playlist ? (en[0]?.playlist ?? "") : "",
    playlist,
    shortIds,
    videos: ordered.map((video) => {
      const fields = {
        title: video.title,
        date: video.date,
        ...(video.duration !== undefined ? { duration: video.duration } : {}),
        url: video.url,
      };
      return video.index !== undefined
        ? { index: video.index, ...fields }
        : fields;
    }),
  };
}

function normalizeEntry(entry) {
  const { titre, ...rest } = entry;
  if (typeof titre === "string") {
    return { title: { fr: titre }, ...rest };
  }
  return entry;
}

const MANAGED_KEYS = new Set([
  "title",
  "date",
  "duration",
  "url",
  "titre",
  "index",
]);

function userFields(entry) {
  return Object.fromEntries(
    Object.entries(entry).filter(([key]) => !MANAGED_KEYS.has(key)),
  );
}

export function mergeVideos(existing, fetched, { sort = true } = {}) {
  const existingByUrl = new Map(
    existing.filter((v) => v.url).map((v) => [v.url, v]),
  );
  const merged = fetched.map((video) => {
    const previous = existingByUrl.get(video.url);
    return previous
      ? {
          ...video,
          ...userFields(previous),
          date: video.date || previous.date,
          duration: video.duration ?? previous.duration,
        }
      : video;
  });
  const fetchedUrls = new Set(fetched.map((v) => v.url));
  const extras = existing
    .filter((v) => v.url && !fetchedUrls.has(v.url))
    .map(normalizeEntry)
    .map(({ index, ...video }) => video);
  const all = [...merged, ...extras];
  return sort
    ? all.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""))
    : all;
}

export async function runExtract({
  path = "youtube_to_markdown.yaml",
  config = {},
  forceDates = false,
} = {}) {
  const startedAt = performance.now();
  const shortsCache = new Map();
  let sourceCount = 0;
  let videoCount = 0;

  for (const channel of config.feed ?? []) {
    if (typeof channel.url !== "string" || !channel.url) continue;

    const channelStartedAt = performance.now();
    const videos = channel.videos ?? [];
    const knownMetadata = forceDates
      ? new Map()
      : new Map(
        videos
          .filter((video) => video.url && (video.date || video.duration > 0))
          .map((video) => [
            videoId(video.url),
            {
              date: typeof video.date === "string" ? video.date : "",
              duration:
                Number.isFinite(video.duration) && video.duration > 0
                  ? video.duration
                  : undefined,
            },
          ]),
      );
    console.error(`→ ${channel.url}`);
    const fetched = await fetchVideos(
      channel.url,
      knownMetadata,
      shortsCache,
    );
    if (fetched.title && !channel.title) channel.title = fetched.title;
    const merged = mergeVideos(videos, fetched.videos, {
      sort: !fetched.playlist,
    });
    const kept = merged.filter((video) => !isShort(video.url, fetched.shortIds));
    const removed = merged.length - kept.length;
    channel.videos = kept;
    if (removed > 0) console.error(`  ${count(removed, "short")} removed`);

    sourceCount += 1;
    videoCount += channel.videos.length;
    console.error(
      `  done in ${formatDuration(performance.now() - channelStartedAt)}`,
    );
  }

  saveConfig(path, config);

  console.error(
    `summary: ${count(sourceCount, "source")}, ${count(videoCount, "video")}, ${formatDuration(performance.now() - startedAt)} elapsed`,
  );
}
