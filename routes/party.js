const crypto = require("node:crypto");
const os = require("node:os");
const qrcode = require("qrcode-generator");

const maxItems = 500;
// A party is about your own music or about YouTube videos.
const sources = { music: "jellyfin", youtube: "youtube" };
const kindOf = (state) => (state.kind === "youtube" ? "youtube" : "music");
const wrongKind = (state) => ({
  status: 409,
  error: kindOf(state) === "youtube" ? "This party plays YouTube videos." : "This party plays your own music."
});
const guestLimit = 3;
const hour = 60 * 60_000;
// Google allows about 100 YouTube searches a day: per guest an evening, and
// all guests together leave the host about 30.
const searchLimits = {
  jellyfin: { perGuest: 60, windowMs: hour / 6 },
  youtube: { perGuest: 10, windowMs: 12 * hour, everyone: 70, everyoneMs: 24 * hour }
};
const ids = { jellyfin: /^[0-9a-z]{8,64}$/i, youtube: /^[\w-]{11}$/ };
const text = (value, max) => typeof value === "string" ? value.trim().slice(0, max) : "";

function cleanItem(value) {
  const source = value?.source;
  if (!Object.hasOwn(ids, source) || typeof value.id !== "string" || !ids[source].test(value.id)) return null;
  const title = text(value.title, 200);
  if (!title) return null;
  const albumId = typeof value.albumId === "string" && ids.jellyfin.test(value.albumId) ? value.albumId : value.id;
  const duration = Number(value.durationMs);
  const thumbnail = source === "youtube"
    ? (typeof value.thumbnail === "string" && value.thumbnail.startsWith("https://") ? value.thumbnail.slice(0, 500) : `https://i.ytimg.com/vi/${value.id}/default.jpg`)
    : `/library/art/${albumId}`;
  return {
    qid: crypto.randomUUID(), source, id: value.id, title, artist: text(value.artist, 160),
    durationMs: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null, thumbnail
  };
}

// Who added a song stays on the server.
const publicItem = (item) => {
  if (!item) return null;
  const { guest, ...rest } = item;
  return rest;
};

// A phone cannot open "localhost", so use this machine's network address then.
function guestUrl(req) {
  let host = String(req.headers.host || "");
  if (/^(localhost|127\.|\[::1\])/i.test(host)) {
    const lan = Object.values(os.networkInterfaces()).flat().find((entry) => entry?.family === "IPv4" && !entry.internal);
    if (lan) host = host.replace(/^(\[::1\]|[^:]+)/, lan.address);
  }
  return `${req.protocol}://${host}/guest.html`;
}

const validState = (value) => Boolean(value && typeof value.enabled === "boolean" && Array.isArray(value.items));

// One queue for the whole party, kept on the server so every screen sees it.
module.exports = function registerPartyRoutes(app, { storage, auth }) {
  const read = () => storage.readJson(storage.paths.party, { enabled: false, current: null, items: [] }, validState);
  const enabled = (state = read()) => state.enabled && auth.isSet();
  const view = (state) => ({
    current: publicItem(state.current), items: state.items.map(publicItem), kind: kindOf(state),
    enabled: enabled(state), passwordSet: auth.isSet()
  });
  const guestView = (state, key) => ({
    enabled: enabled(state), kind: kindOf(state), limit: guestLimit, current: publicItem(state.current),
    items: state.items.map((item) => ({ ...publicItem(item), mine: item.guest === key }))
  });
  const searches = new Map();

  function allowSearch(req, source) {
    const limit = searchLimits[source];
    const recent = (key, windowMs) => (searches.get(key) || []).filter((time) => time > Date.now() - windowMs);
    const key = `${source}:${req.socket.remoteAddress}`;
    const own = recent(key, limit.windowMs);
    const all = limit.everyone ? recent(source, limit.everyoneMs) : [];
    if (own.length >= limit.perGuest || (limit.everyone && all.length >= limit.everyone)) return false;
    searches.set(key, [...own, Date.now()]);
    if (limit.everyone) searches.set(source, [...all, Date.now()]);
    return true;
  }

  // What a guest may read without logging in, and only during a party.
  function guestAccess(req) {
    const state = read();
    if (req.method !== "GET" || !enabled(state)) return false;
    const kind = kindOf(state);
    const term = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (/^\/library\/art\/[0-9a-z]+$/i.test(req.path)) return true;
    if (kind === "youtube" && req.path === "/api/videos/playlists") return true;
    if (kind === "music" && req.path === "/api/music/search") return req.query.type === "track" && term.length >= 2 && allowSearch(req, "jellyfin");
    if (kind === "youtube" && req.path === "/api/videos/search") return term.length >= 2 && allowSearch(req, "youtube");
    return false;
  }

  function change(res, update, { needsParty = true } = {}) {
    const state = read();
    if (needsParty && !view(state).enabled) return res.status(409).json({ error: "Party mode is off." });
    const problem = update(state);
    if (problem) return res.status(problem.status).json({ error: problem.error });
    storage.writeJson(storage.paths.party, state);
    res.json(view(state));
  }

  app.get("/api/guest/party", (req, res) => res.json(guestView(read(), req.socket.remoteAddress)));

  app.post("/api/guest/queue", (req, res) => {
    // Guests cannot choose the picture that other screens load.
    const item = req.is("application/json") ? cleanItem({ ...req.body, thumbnail: undefined }) : null;
    if (!item) return res.status(400).json({ error: "This item cannot be added." });
    const state = read();
    if (!enabled(state)) return res.status(409).json({ error: "Party mode is off." });
    if (item.source !== sources[kindOf(state)]) return res.status(409).json({ error: wrongKind(state).error });
    const key = req.socket.remoteAddress;
    if (state.items.filter((entry) => entry.guest === key).length >= guestLimit) {
      return res.status(409).json({ error: `You already have ${guestLimit} songs waiting.` });
    }
    if (state.items.length >= maxItems) return res.status(409).json({ error: "The party queue is full." });
    state.items.push({ ...item, guest: key });
    storage.writeJson(storage.paths.party, state);
    res.json(guestView(state, key));
  });

  app.get("/api/party/invite", (req, res) => {
    const url = guestUrl(req);
    const qr = qrcode(0, "M");
    qr.addData(url);
    qr.make();
    res.json({ url, qr: `data:image/svg+xml,${encodeURIComponent(qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true }))}` });
  });

  app.get("/api/party", (_req, res) => res.json(view(read())));

  app.put("/api/party", (req, res) => {
    const { enabled, kind } = req.body || {};
    if (kind !== undefined) {
      if (!Object.hasOwn(sources, kind)) return res.status(400).json({ error: "Choose music or YouTube." });
      return change(res, (state) => { state.kind = kind; }, { needsParty: false });
    }
    if (typeof enabled !== "boolean") return res.status(400).json({ error: "Choose party mode on or off." });
    if (enabled && !auth.isSet()) return res.status(409).json({ error: "Set a password under Manage → Password first." });
    change(res, (state) => { state.enabled = enabled; }, { needsParty: false });
  });

  app.post("/api/party/queue", (req, res) => {
    const item = cleanItem(req.body);
    if (!item) return res.status(400).json({ error: "This item cannot be added." });
    change(res, (state) => {
      if (item.source !== sources[kindOf(state)]) return wrongKind(state);
      if (state.items.length >= maxItems) return { status: 409, error: "The party queue is full." };
      state.items.push(item);
    });
  });

  app.patch("/api/party/queue/:qid", (req, res) => {
    const position = req.body?.position;
    if (!Number.isInteger(position) || position < 0) return res.status(400).json({ error: "Invalid queue position." });
    change(res, (state) => {
      const from = state.items.findIndex((item) => item.qid === req.params.qid);
      if (from < 0) return { status: 404, error: "That song is no longer waiting." };
      const [item] = state.items.splice(from, 1);
      state.items.splice(Math.min(position, state.items.length), 0, item);
    });
  });

  app.delete("/api/party/queue/:qid", (req, res) => change(res, (state) => {
    state.items = state.items.filter((item) => item.qid !== req.params.qid);
  }));

  app.delete("/api/party/queue", (_req, res) => change(res, (state) => { state.items = []; }));

  // "from" names the song that finished, so two requests cannot skip two songs.
  app.post("/api/party/advance", (req, res) => change(res, (state) => {
    if ((state.current?.qid ?? null) !== (req.body?.from ?? null)) return;
    state.current = state.items.shift() || null;
  }));

  return { guestAccess };
};
