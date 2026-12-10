const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

function cleanHost(hostname) {
  return `${hostname ?? ""}`.toLowerCase().replace(/^(www\.|m\.|music\.)/, "");
}

export function parseYoutubeVideoId(value) {
  const text = `${value ?? ""}`.trim();
  if (!text) return null;
  if (VIDEO_ID.test(text)) return text;

  let url;
  try {
    url = new URL(text);
  } catch {
    try {
      url = new URL(`https://${text}`);
    } catch {
      return null;
    }
  }

  const host = cleanHost(url.hostname);
  if (host === "youtu.be") {
    const id = url.pathname.split("/").filter(Boolean)[0];
    return VIDEO_ID.test(id ?? "") ? id : null;
  }
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const query = url.searchParams.get("v");
    if (VIDEO_ID.test(query ?? "")) return query;
    const path = url.pathname.match(
      /^\/(?:embed|live|shorts)\/([A-Za-z0-9_-]{11})(?:\/|$)/,
    );
    return path ? path[1] : null;
  }
  return null;
}

export function requireYoutubeVideoId(value) {
  const id = parseYoutubeVideoId(value);
  if (!id) throw new Error(`not a YouTube video URL or id: ${value}`);
  return id;
}

export function parseVideoIds(values) {
  const list = Array.isArray(values) ? values : values ? [values] : [];
  return [...new Set(list.map((value) => requireYoutubeVideoId(value)))];
}

export function parseLimit(value) {
  if (value === undefined || value === null || value === "") return Infinity;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`limit must be a positive integer: ${value}`);
  }
  return number;
}

export function feedVideoIds(feed) {
  const ids = new Set();
  for (const channel of feed ?? []) {
    for (const video of channel.videos ?? []) {
      const id = parseYoutubeVideoId(video.url);
      if (id) ids.add(id);
    }
  }
  return ids;
}

export function assertVideoIdsInFeed(feed, videoIds) {
  const known = feedVideoIds(feed);
  for (const id of videoIds) {
    if (!known.has(id)) {
      throw new Error(`video not found in the feed: ${id}`);
    }
  }
}

export function selectJobsByVideoIds(jobs, videoIds) {
  if (!Array.isArray(videoIds) || videoIds.length === 0) return jobs;
  const wanted = new Set(videoIds);
  return jobs.filter((job) => wanted.has(parseYoutubeVideoId(job.url)));
}
