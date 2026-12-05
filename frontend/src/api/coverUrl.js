// Open Library serves each cover through two redirects to archive.org, which takes 0.5–1.5 s. Covers are therefore
// requested from wsrv.nl, a free image cache on Cloudflare's network: it fetches the Open Library -L image once, resizes it
// to WebP and serves later requests from a nearby copy. coverFallback is the direct Open Library URL, used if the cache
// fails. The stored URL is never changed, only what the browser requests.
const OPEN_LIBRARY_COVER = /^https:\/\/(covers\.openlibrary\.org\/b\/[a-z0-9]+\/[^/?#]+)-[SML](\.jpg)(?:\?[^#]*)?$/i;
const WIDTH = { small: 120, medium: 360, large: 600 };

// When VITE_COVERS_BASE is set, covers come from our own copy (the covers Worker in front of R2), which answers stored covers
// at once and redirects to the wsrv.nl copy for any it has not stored yet.
const COVERS_BASE = (import.meta.env?.VITE_COVERS_BASE || "").replace(/\/+$/, "");
const OPEN_LIBRARY_KEY = /^covers\.openlibrary\.org\/b\/([a-z]{2,8})\/([A-Za-z0-9_-]{1,64})$/i;

export function coverSrc(url, size = "medium") {
  const match = typeof url === "string" ? OPEN_LIBRARY_COVER.exec(url) : null;
  if (!match) return url;
  const width = WIDTH[size] || WIDTH.medium;
  const key = COVERS_BASE ? OPEN_LIBRARY_KEY.exec(match[1]) : null;
  if (key) return `${COVERS_BASE}/b/${key[1].toLowerCase()}/${key[2]}/${width}.webp`;
  const source = encodeURIComponent(`${match[1]}-L${match[2]}`);
  return `https://wsrv.nl/?url=${source}&w=${WIDTH[size] || WIDTH.medium}&we&output=webp&q=80`;
}

export function coverFallback(url, size = "medium") {
  const match = typeof url === "string" ? OPEN_LIBRARY_COVER.exec(url) : null;
  return match ? `https://${match[1]}-${size === "large" ? "L" : "M"}${match[2]}` : null;
}
