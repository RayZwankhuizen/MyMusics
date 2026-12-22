const crypto = require("node:crypto");
const { promisify } = require("node:util");

const scrypt = promisify(crypto.scrypt);
const cookieName = "mymusics_session";
const sessionMs = 365 * 24 * 60 * 60 * 1000;
const maxFailures = 5;
const lockMs = 60_000;
// The guest page and what it needs to look like the rest of the app.
const openPaths = new Set([
  "/health", "/login.html", "/login.js", "/manage-api.mjs", "/favicon.ico",
  "/guest.html", "/guest.mjs", "/party-list.mjs", "/party.css",
  "/style.css", "/app-theme.css", "/video-options.css", "/fonts/Inter-Regular.ttf"
]);

const validRecord = (value) => Boolean(value && typeof value === "object"
  && [value.salt, value.hash, value.secret].every((entry) => entry === "" || typeof entry === "string"));

// Optional password. Without one, MyMusics behaves as before.
function createAuth({ storage }) {
  let guestAccess = () => false;
  const failures = new Map();
  // Deleting auth.json resets a forgotten password.
  const read = () => storage.readJson(storage.paths.auth, { salt: "", hash: "", secret: "" }, validRecord);
  const isSet = () => Boolean(read().hash);
  const sign = (secret, expires) => crypto.createHmac("sha256", secret).update(String(expires)).digest("base64url");
  const equal = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

  function loggedIn(req) {
    const { hash, secret } = read();
    if (!hash) return true;
    const token = String(req.headers.cookie || "").split(";").map((part) => part.trim())
      .find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) || "";
    const [expires, signature = ""] = token.split(".");
    return Number(expires) > Date.now() && equal(signature, sign(secret, expires));
  }

  // The MPV host player fetches its audio from this server without a cookie.
  function ownPlayerRequest(req) {
    const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
    return loopback && ["GET", "HEAD"].includes(req.method)
      && (req.path === "/api/radio-stream" || /^\/library\/audio\/[^/]+$/.test(req.path));
  }

  // Everything needs a login unless it is listed here.
  function guard(req, res, next) {
    if (openPaths.has(req.path) || req.path.startsWith("/api/auth/") || req.path.startsWith("/api/guest/")
      || ownPlayerRequest(req) || loggedIn(req) || guestAccess(req)) return next();
    if (req.method === "GET" && (req.path === "/" || req.path.endsWith(".html"))) {
      return res.redirect(`/login.html?next=${encodeURIComponent(req.originalUrl)}`);
    }
    res.status(401).json({ error: "Log in to MyMusics first." });
  }

  function startSession(res, secret) {
    const expires = Date.now() + sessionMs;
    res.cookie(cookieName, `${expires}.${sign(secret, expires)}`, { httpOnly: true, sameSite: "strict", maxAge: sessionMs, path: "/" });
  }

  async function passwordMatches(req, res, password) {
    const key = req.socket.remoteAddress;
    const entry = failures.get(key) || { count: 0, until: 0 };
    if (entry.until > Date.now()) {
      res.status(429).json({ error: "Too many wrong passwords. Wait a minute and try again." });
      return false;
    }
    const { salt, hash } = read();
    const attempt = (await scrypt(String(password || ""), salt, 32)).toString("base64url");
    if (equal(attempt, hash)) {
      failures.delete(key);
      return true;
    }
    entry.count++;
    if (entry.count >= maxFailures) Object.assign(entry, { count: 0, until: Date.now() + lockMs });
    failures.set(key, entry);
    res.status(403).json({ error: "Wrong password." });
    return false;
  }

  function register(app) {
    function fromThisPage(req, res) {
      const origin = req.get("origin");
      if (req.is("application/json") && (!origin || origin === `${req.protocol}://${req.get("host")}`)) return true;
      res.status(403).json({ error: "This can only be done from this MyMusics page." });
      return false;
    }

    app.get("/api/auth/status", (req, res) => res.json({ passwordSet: isSet(), loggedIn: loggedIn(req) }));

    app.post("/api/auth/login", async (req, res) => {
      if (!fromThisPage(req, res)) return;
      if (!isSet()) return res.json({ ok: true });
      if (!await passwordMatches(req, res, req.body?.password)) return;
      startSession(res, read().secret);
      res.json({ ok: true });
    });

    app.post("/api/auth/logout", (req, res) => {
      if (!fromThisPage(req, res)) return;
      res.clearCookie(cookieName, { path: "/" }).json({ ok: true });
    });

    // Set, change or (with an empty password) remove the password.
    app.put("/api/auth/password", async (req, res) => {
      if (!fromThisPage(req, res)) return;
      const password = typeof req.body?.password === "string" ? req.body.password : null;
      if (password === null || (password && (password.length < 6 || password.length > 200))) {
        return res.status(400).json({ error: "Use a password of at least 6 characters." });
      }
      if (isSet() && !await passwordMatches(req, res, req.body.current)) return;
      const record = { salt: "", hash: "", secret: "" };
      if (password) {
        record.salt = crypto.randomBytes(16).toString("base64url");
        record.hash = (await scrypt(password, record.salt, 32)).toString("base64url");
        // A new secret logs out every other device.
        record.secret = crypto.randomBytes(32).toString("base64url");
      }
      storage.writeJson(storage.paths.auth, record, 0o600);
      if (password) startSession(res, record.secret);
      res.json({ passwordSet: Boolean(password) });
    });
  }

  const allowGuests = (check) => { guestAccess = check; };

  return Object.freeze({ guard, register, isSet, loggedIn, allowGuests });
}

module.exports = { createAuth };
