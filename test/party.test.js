const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const express = require("express");
const { chromium } = require("playwright");
const { createStorage } = require("../storage");
const { createAuth } = require("../middleware/auth");
const registerPartyRoutes = require("../routes/party");

async function start(t) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "mymusics-party-"));
	const storage = createStorage({ dataDir: path.join(root, "data"), rootDir: root });
	const auth = createAuth({ storage });
	const app = express();
	app.use(auth.guard);
	app.use(express.json());
	auth.register(app);
	auth.allowGuests(registerPartyRoutes(app, { storage, auth }).guestAccess);
	app.get("/api/videos/search", (_req, res) => res.json({ results: [] }));
	app.get("/api/music/search", (_req, res) => res.json({ results: [{ id: "c".repeat(32), title: "Found song", artist: "Band", art: "/library/art/x" }] }));
	app.get("/api/radio-stream", (_req, res) => res.send("audio"));
	app.use(express.static(path.join(__dirname, "../public")));
	const server = app.listen(0, "127.0.0.1");
	await new Promise((resolve) => server.once("listening", resolve));
	t.after(() => {
		server.closeAllConnections();
		server.close();
		fs.rmSync(root, { recursive: true, force: true });
	});
	const base = `http://127.0.0.1:${server.address().port}`;
	const call = async (url, method = "GET", body, cookie = "") => {
		const response = await fetch(base + url, {
			method,
			redirect: "manual",
			headers: { cookie, ...(body ? { "Content-Type": "application/json" } : {}) },
			body: body ? JSON.stringify(body) : undefined,
		});
		const text = await response.text();
		let json = null;
		try { json = JSON.parse(text); } catch {}
		return { status: response.status, json, cookie: response.headers.get("set-cookie")?.split(";")[0] || "", location: response.headers.get("location") };
	};
	return { base, call, storage };
}

const song = (id, title) => ({ source: "youtube", id, title });

test("a password protects everything except logging in and the host player", async (t) => {
	const { call, storage } = await start(t);
	assert.equal((await call("/api/party")).status, 200, "open without a password");
	assert.equal((await call("/api/party", "PUT", { enabled: true })).status, 409, "party mode needs a password");

	const set = await call("/api/auth/password", "PUT", { password: "letmein1" });
	assert.equal(set.status, 200);
	assert.ok(set.cookie);
	assert.doesNotMatch(fs.readFileSync(storage.paths.auth, "utf8"), /letmein1/);

	assert.equal((await call("/api/party")).status, 401);
	assert.equal((await call("/api/party", "GET", null, "mymusics_session=9999999999999.forged")).status, 401);
	assert.match((await call("/party.html")).location, /^\/login\.html\?next=/);
	assert.equal((await call("/party.mjs")).status, 401);
	assert.equal((await call("/login.html")).status, 200);
	assert.equal((await call("/api/radio-stream")).status, 200, "MPV on this machine needs no cookie");
	assert.equal((await call("/api/party", "GET", null, set.cookie)).status, 200);

	assert.equal((await call("/api/auth/password", "PUT", { password: "another1", current: "wrong" }, set.cookie)).status, 403);
	const changed = await call("/api/auth/password", "PUT", { password: "another1", current: "letmein1" }, set.cookie);
	assert.equal(changed.status, 200);
	assert.equal((await call("/api/party", "GET", null, set.cookie)).status, 401, "other devices are logged out");

	for (let i = 0; i < 5; i++) assert.equal((await call("/api/auth/login", "POST", { password: "nope" })).status, 403);
	assert.equal((await call("/api/auth/login", "POST", { password: "another1" })).status, 429);
});

test("songs join at the bottom, can be reordered and advance once", async (t) => {
	const { call } = await start(t);
	const { cookie } = await call("/api/auth/password", "PUT", { password: "letmein1" });
	const api = (url, method, body) => call(url, method, body, cookie);
	assert.equal((await api("/api/party/queue", "POST", song("aaaaaaaaaaa", "One"))).status, 409, "party mode is off");
	await api("/api/party", "PUT", { enabled: true });
	assert.equal((await api("/api/party/queue", "POST", { source: "youtube", id: "../x", title: "Bad" })).status, 400);
	const own = { source: "jellyfin", id: "a".repeat(32), title: "Two" };
	assert.equal((await api("/api/party/queue", "POST", song("aaaaaaaaaaa", "One"))).status, 409, "a music party");
	await api("/api/party", "PUT", { kind: "youtube" });
	assert.equal((await api("/api/party/queue", "POST", own)).status, 409, "a YouTube party");
	await api("/api/party/queue", "POST", song("aaaaaaaaaaa", "One"));
	await api("/api/party/queue", "POST", song("bbbbbbbbbbb", "Two"));
	let state = (await api("/api/party/queue", "POST", song("ccccccccccc", "Three"))).json;
	assert.deepEqual(state.items.map(({ title }) => title), ["One", "Two", "Three"]);

	state = (await api(`/api/party/queue/${state.items[2].qid}`, "PATCH", { position: 0 })).json;
	assert.deepEqual(state.items.map(({ title }) => title), ["Three", "One", "Two"]);

	state = (await api("/api/party/advance", "POST", { from: null })).json;
	assert.equal(state.current.title, "Three");
	const finished = state.current.qid;
	await api("/api/party/advance", "POST", { from: finished });
	state = (await api("/api/party/advance", "POST", { from: finished })).json;
	assert.equal(state.current.title, "One", "a repeated report does not skip a song");
});

test("the party screen plays the queue one song after another", async (t) => {
	const { base, call } = await start(t);
	const { cookie } = await call("/api/auth/password", "PUT", { password: "letmein1" });
	await call("/api/party", "PUT", { enabled: true }, cookie);
	for (const [id, title] of [["a".repeat(32), "First"], ["b".repeat(32), "Second"]]) {
		await call("/api/party/queue", "POST", { source: "jellyfin", id, title }, cookie);
	}
	const browser = await chromium.launch();
	t.after(() => browser.close());
	const page = await browser.newPage();
	// A tenth of a second of silence.
	const wav = Buffer.alloc(1644);
	wav.write("RIFF", 0); wav.writeUInt32LE(1636, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
	wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
	wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(1600, 40);
	const played = [];
	await page.route("**/library/**", (route) => {
		if (route.request().url().includes("/audio/")) played.push(new URL(route.request().url()).pathname.at(-1));
		return route.fulfill({ contentType: "audio/wav", body: wav });
	});

	await page.goto(`${base}/party.html`);
	await page.locator("#login-password").fill("letmein1");
	await page.getByRole("button", { name: "Log in" }).click();
	await page.getByRole("heading", { name: "Party" }).waitFor();
	await page.locator("#party-queue li").first().waitFor();
	await page.getByRole("button", { name: "Play on this screen" }).click();
	await page.waitForFunction(() => document.querySelector("#party-now-title").textContent === "Nothing yet"
		&& !document.querySelector("#party-queue li"));
	assert.deepEqual([...new Set(played)], ["a", "b"]);
});

test("guests can search and add during a party, but nothing else", async (t) => {
	const { call } = await start(t);
	const { cookie } = await call("/api/auth/password", "PUT", { password: "letmein1" });
	const search = "/api/music/search?type=track&q=song";
	assert.equal((await call(search)).status, 401, "no searching outside a party");
	assert.equal((await call("/api/guest/queue", "POST", song("aaaaaaaaaaa", "Early"))).status, 409);
	await call("/api/party", "PUT", { enabled: true }, cookie);

	assert.equal((await call(search)).status, 200);
	assert.equal((await call("/api/music/search?type=all&q=song")).status, 401);
	assert.equal((await call("/api/party")).status, 401);
	assert.equal((await call("/api/party/advance", "POST", { from: null })).status, 401);
	assert.equal((await call("/api/party/invite")).status, 401);
	assert.equal((await call("/api/videos/search?q=song")).status, 401, "no YouTube during a music party");
	await call("/api/party", "PUT", { kind: "youtube" }, cookie);
	assert.equal((await call(search)).status, 401, "no music search during a YouTube party");
	assert.equal((await call("/manage.js")).status, 401);
	assert.equal((await call("/guest.html")).status, 200);

	let added;
	for (const id of ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc"]) {
		added = await call("/api/guest/queue", "POST", { ...song(id, id), thumbnail: "https://tracker.example/x.png" });
		assert.equal(added.status, 200);
	}
	assert.match(added.json.items[0].thumbnail, /^https:\/\/i\.ytimg\.com\//);
	assert.ok(added.json.items.every((item) => item.mine && !("guest" in item)));
	assert.equal((await call("/api/guest/queue", "POST", song("ddddddddddd", "Four"))).status, 409);
	assert.equal((await call("/api/party/queue", "POST", song("ddddddddddd", "Host"), cookie)).status, 200, "the host has no limit");

	for (let i = 0; i < 10; i++) assert.equal((await call("/api/videos/search?q=song")).status, 200);
	assert.equal((await call("/api/videos/search?q=song")).status, 401, "ten YouTube searches per guest");
	assert.equal((await call("/api/videos/search?q=song", "GET", null, cookie)).status, 200, "the host is not limited");

	const invite = await call("/api/party/invite", "GET", null, cookie);
	assert.match(invite.json.url, /\/guest\.html$/);
	assert.match(invite.json.qr, /^data:image\/svg\+xml,/);
});

test("a phone can search and add a song on the guest page", async (t) => {
	const { base, call } = await start(t);
	const { cookie } = await call("/api/auth/password", "PUT", { password: "letmein1" });
	await call("/api/party", "PUT", { enabled: true }, cookie);
	const browser = await chromium.launch();
	t.after(() => browser.close());
	const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
	await page.goto(`${base}/guest.html`);
	await page.locator("#guest-query").fill("song");
	await page.getByRole("button", { name: "Search" }).click();
	await page.getByRole("button", { name: "Add Found song" }).click();
	await page.locator("#guest-queue li", { hasText: "Found song" }).waitFor();
	assert.equal(await page.locator("#guest-count").textContent(), "1 of 3 yours");
});

test("with host output the server plays the party queue", async (t) => {
	const { base, call } = await start(t);
	const { cookie } = await call("/api/auth/password", "PUT", { password: "letmein1" });
	await call("/api/party", "PUT", { enabled: true }, cookie);
	for (const [id, title] of [["a".repeat(32), "First"], ["b".repeat(32), "Second"]]) {
		await call("/api/party/queue", "POST", { source: "jellyfin", id, title }, cookie);
	}
	const browser = await chromium.launch();
	t.after(() => browser.close());
	const context = await browser.newContext();
	const [name, value] = cookie.split("=");
	await context.addCookies([{ name, value, url: base }]);
	await context.addInitScript(() => localStorage.setItem("mymusics:playback-target", "host"));
	const page = await context.newPage();
	const commands = [];
	let playing = "";
	await page.route("**/api/host-player/**", (route) => {
		const url = route.request().url();
		const body = route.request().postDataJSON();
		if (url.endsWith("/mpv")) return route.fulfill({ json: { installed: true } });
		if (url.endsWith("/status")) {
			return route.fulfill({ json: { activeType: "music", decks: { a: { path: `/library/audio/${playing}`, ended: true } } } });
		}
		if (url.endsWith("/music")) {
			playing = body.id;
			commands.push(body.id[0]);
		}
		if (url.endsWith("/control")) commands.push(body.action);
		return route.fulfill({ json: { ok: true, sessionId: "s" } });
	});
	await page.route("**/library/**", (route) => route.fulfill({ body: "" }));
	await page.goto(`${base}/party.html`);
	await page.getByRole("button", { name: "Play on the server" }).click();
	await page.waitForFunction(() => document.querySelector("#party-now-title").textContent === "Nothing yet"
		&& !document.querySelector("#party-queue li"));
	await page.waitForTimeout(300);
	assert.deepEqual(commands.filter((command) => command !== "stop"), ["a", "b"]);
	assert.equal(commands.at(-1), "stop");
	assert.equal(await page.locator("#party-audio").getAttribute("src"), null, "the browser plays nothing");
});
