// Bookvane covers: serves book covers from our own R2 bucket so every stored cover loads in a fraction of a second.
//
// GET  /b/{kind}/{key}/{width}.webp  the stored cover; when it is not stored yet, a redirect to the wsrv.nl copy the app used
//                                    before, so a missing cover is never a broken image.
// POST /fill                         stores up to FILL_BATCH covers. Only the fill job can call it (header x-fill-secret);
//                                    the public route never writes, so nobody else can add objects or run up writes.
//
// Runs on the Workers Free plan: past 100,000 requests a day Cloudflare refuses requests instead of charging, and the app then
// falls back to the direct Open Library cover.
const PATH = /^\/b\/([a-z]{2,8})\/([A-Za-z0-9_-]{1,64})\/(120|360|600)\.webp$/;
const FILL_BATCH = 40;          // the free plan allows 50 outside fetches per request
const MIN_BYTES = 1000;         // smaller answers are Open Library's blank placeholder, not a cover

function source(kind, key, width) {
  const original = encodeURIComponent(`covers.openlibrary.org/b/${kind}/${key}-L.jpg`);
  return `https://wsrv.nl/?url=${original}&w=${width}&we&output=webp&q=80`;
}

async function fillOne(env, item) {
  const match = typeof item === "string" ? PATH.exec(`/b/${item}.webp`) : null;
  if (!match) return "bad";
  const [, kind, key, width] = match;
  const objectKey = `${kind}/${key}/${width}.webp`;
  if (await env.COVERS.head(objectKey)) return "kept";
  const response = await fetch(source(kind, key, width));
  if (!response.ok || !(response.headers.get("content-type") || "").startsWith("image/")) return "missing";
  const body = await response.arrayBuffer();
  if (body.byteLength < MIN_BYTES) return "missing";
  await env.COVERS.put(objectKey, body, { httpMetadata: { contentType: "image/webp" } });
  return "stored";
}

async function fill(request, env) {
  if (!env.FILL_SECRET || request.headers.get("x-fill-secret") !== env.FILL_SECRET) return new Response("Forbidden", { status: 403 });
  let items;
  try {
    items = (await request.json()).items;
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  if (!Array.isArray(items) || items.length > FILL_BATCH) return new Response("Bad request", { status: 400 });
  const results = await Promise.all(items.map((item) => fillOne(env, item).catch(() => "failed")));
  const counts = {};
  for (const result of results) counts[result] = (counts[result] || 0) + 1;
  return Response.json(counts);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/fill" && request.method === "POST") return fill(request, env);
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    const match = PATH.exec(url.pathname);
    if (!match) return new Response("Not found", { status: 404 });
    const [, kind, key, width] = match;
    const object = await env.COVERS.get(`${kind}/${key}/${width}.webp`);
    if (!object) {
      return new Response(null, { status: 302, headers: { location: source(kind, key, width), "cache-control": "public, max-age=3600",
                                                          "access-control-allow-origin": "*" } });
    }
    return new Response(request.method === "HEAD" ? null : object.body, {
      headers: { "content-type": "image/webp", "cache-control": "public, max-age=31536000, immutable", etag: object.httpEtag,
                 "access-control-allow-origin": "*" },
    });
  },
};
