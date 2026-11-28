// AU V3 local server: serves the website and relays public Roblox data to it.
// Run:  node server.js    then open http://localhost:8080   (Node 18 or newer, no packages needed)
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || "127.0.0.1"; // use HOST=0.0.0.0 when hosting online
const CACHE_MS = 30000;
const FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/logo.webp": ["logo.webp", "image/webp"],
  "/poster.jpg": ["poster.jpg", "image/jpeg"],
  "/showcase.mp4": ["showcase.mp4", "video/mp4"],
};
const cache = new Map();

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function getJson(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  let res;
  try {
    res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10000) });
  } catch {
    if (hit) return hit.data;
    throw new ApiError(502, "Could not reach Roblox.");
  }
  if (!res.ok) {
    if (hit) return hit.data; // serve the last good answer while Roblox is busy
    if (res.status === 429) throw new ApiError(429, "Roblox is rate limiting requests. Wait a minute.");
    if (res.status === 400 || res.status === 404) throw new ApiError(404, "Roblox could not find that game.");
    throw new ApiError(502, "Roblox returned error " + res.status + ".");
  }
  const data = await res.json();
  if (cache.size > 500) cache.clear();
  cache.set(url, { at: Date.now(), data });
  return data;
}

async function gameInfo(placeId) {
  const { universeId } = await getJson(`https://apis.roblox.com/universes/v1/places/${placeId}/universe`);
  if (!universeId) throw new ApiError(404, "Roblox could not find that game.");
  const info = (await getJson(`https://games.roblox.com/v1/games?universeIds=${universeId}`)).data?.[0];
  if (!info) throw new ApiError(404, "Roblox could not find that game.");
  let thumb = null;
  try {
    const wide = await getJson(`https://thumbnails.roblox.com/v1/games/multiget/thumbnails?universeIds=${universeId}&countPerUniverse=1&size=768x432&format=Png`);
    thumb = wide.data?.[0]?.thumbnails?.[0]?.imageUrl || null;
    if (!thumb) {
      const icon = await getJson(`https://thumbnails.roblox.com/v1/games/icons?universeIds=${universeId}&size=512x512&format=Png`);
      thumb = icon.data?.[0]?.imageUrl || null;
    }
  } catch { /* a missing picture should not hide the game */ }
  return { name: info.name, playing: info.playing, maxPlayers: info.maxPlayers, thumb };
}

async function serverList(placeId) {
  const json = await getJson(`https://games.roblox.com/v1/games/${placeId}/servers/Public?sortOrder=Desc&limit=25`);
  const servers = (json.data || []).map((s) => ({ id: s.id, playing: s.playing || 0, maxPlayers: s.maxPlayers, ping: s.ping }));
  return { servers, more: Boolean(json.nextPageCursor) };
}

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function sendFile(req, res, [name, type]) {
  const file = path.join(__dirname, name);
  fs.stat(file, (err, stat) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    if (name === "index.html") {
      return fs.readFile(file, "utf8", (e, html) => {
        if (e) { res.writeHead(500); return res.end("Read error"); }
        res.writeHead(200, { "content-type": type });
        res.end(html.replace("<head>", "<head><script>window.AU_LIVE=true</script>"));
      });
    }
    let start = 0, end = stat.size - 1, status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    if (range && (range[1] || range[2])) {
      if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(Number(range[2]), end); }
      else start = Math.max(stat.size - Number(range[2]), 0);
      if (start > end) { res.writeHead(416, { "content-range": `bytes */${stat.size}` }); return res.end(); }
      status = 206;
    }
    const headers = { "content-type": type, "content-length": end - start + 1, "accept-ranges": "bytes" };
    if (status === 206) headers["content-range"] = `bytes ${start}-${end}/${stat.size}`;
    res.writeHead(status, headers);
    fs.createReadStream(file, { start, end }).on("error", () => res.destroy()).pipe(res);
  });
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/game" || url.pathname === "/api/servers") {
      const placeId = url.searchParams.get("placeId") || "";
      if (!/^\d{1,19}$/.test(placeId)) return sendJson(res, 400, { error: "Invalid Place ID." });
      const data = url.pathname === "/api/game" ? await gameInfo(placeId) : await serverList(placeId);
      return sendJson(res, 200, data);
    }
    if (Object.hasOwn(FILES, url.pathname)) return sendFile(req, res, FILES[url.pathname]);
    res.writeHead(404); res.end("Not found");
  } catch (err) {
    sendJson(res, err.status || 500, { error: err.status ? err.message : "Server error." });
    if (!err.status) console.error(err);
  }
}).listen(PORT, HOST, () => console.log(`AU V3 running at http://localhost:${PORT}`));
