const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const express = require("express");
const { chromium } = require("playwright");
const registerMetadataProviderRoutes = require("../routes/metadata-providers");

const ttml = `<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1.0" end="3.0"><span begin="1.0" end="2.0">Hello</span> <span begin="2.0" end="3.0">world</span></p><p begin="1:05.5" end="1:08"><span begin="1:05.5" end="1:08">Again</span></p></div></body></tt>`;

async function serve(t, app) {
	const server = app.listen(0, "127.0.0.1");
	await new Promise((resolve) => server.once("listening", resolve));
	t.after(() => {
		server.closeAllConnections();
		server.close();
	});
	return `http://127.0.0.1:${server.address().port}`;
}

test("word-timed lyrics are passed on, cached, and missing songs give nothing", async (t) => {
	const asked = [];
	const app = express();
	registerMetadataProviderRoutes(app, {
		fetch: async (url) => {
			asked.push(url);
			return url.includes("Known") ? Response.json({ ttml }) : Response.json({ error: "API key required" }, { status: 401 });
		},
	});
	const base = await serve(t, app);
	const get = async (title) => (await fetch(`${base}/lyrics/words?artist=A&title=${title}`)).json();
	assert.equal((await get("Known")).source, "Better Lyrics");
	await get("Known");
	assert.equal(await get("Other"), null);
	assert.equal(asked.length, 2);
});

test("the YouTube page shows lyrics for the video and overlays them in fullscreen", async (t) => {
	const app = express();
	app.use(express.static(path.join(__dirname, "../public")));
	app.get("/lyrics/words", (req, res) => res.json(req.query.artist === "Band" && req.query.title === "Song" ? { ttml, source: "Better Lyrics" } : null));
	app.use("/api", (_req, res) => res.json({ playlists: [] }));
	const base = await serve(t, app);
	const browser = await chromium.launch();
	t.after(() => browser.close());
	const page = await browser.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(error.message));
	// A player that is two seconds into a video.
	await page.route("https://www.youtube.com/iframe_api", (route) => route.fulfill({
		contentType: "text/javascript",
		body: `window.YT = { PlayerState: {}, Player: class {
			constructor(_id, { events }) { setTimeout(() => events.onReady({ target: this })); }
			getPlaylist() { return []; } loadVideoById() {} playVideo() {} stopVideo() {} unMute() {} mute() {}
			getCurrentTime() { return 2.1; } getVideoData() { return {}; } getPlayerState() { return 1; }
		} }; window.onYouTubeIframeAPIReady();`,
	}));
	await page.goto(`${base}/youtube.html`);

	assert.deepEqual(await page.evaluate(async () => {
		const { songFromVideo } = await import("/video-lyrics.mjs");
		return [
			songFromVideo("Elmo &amp; Patsy - Grandma (Official Video)", "ElmoPatsyVEVO"),
			songFromVideo("Present Face by Garfunkel and Oates", "Garfunkel And Oates"),
			songFromVideo("Grandpa&#39;s Gonna Sue", "Dr. Elmo - Topic"),
		];
	}), [
		{ artist: "Elmo & Patsy", title: "Grandma" },
		{ artist: "Garfunkel and Oates", title: "Present Face" },
		{ artist: "Dr. Elmo", title: "Grandpa's Gonna Sue" },
	]);

	await page.locator("#video-playlist-url").fill("https://youtu.be/dQw4w9WgXcQ");
	await page.locator("#video-load-playlist button").click();
	await page.locator("#video-title").waitFor();
	await page.evaluate(async () => {
		const { createVideoLyrics } = await import("/video-lyrics.mjs");
		const lyrics = createVideoLyrics({ elapsedTime: () => 2.1 });
		lyrics.show({ id: "other", title: "Loading title…", author: "Loading artist…" });
		// The real title arrives once the video starts.
		setTimeout(() => lyrics.show({ id: "other", title: "Band - Song", author: "" }), 500);
	});
	await page.locator("#video-lyrics summary").click();
	await page.locator(".lyric-line.active", { hasText: "Hello world" }).waitFor();
	assert.equal(await page.locator(".lyric-line.active .sung").count(), 2);

	assert.equal(await page.locator("#video-lyrics-overlay").isVisible(), false);
	await page.locator("#video-fullscreen").click();
	await page.locator("#video-lyrics-overlay").waitFor();
	assert.equal(await page.locator("#video-lyrics-overlay p").first().textContent(), "Hello world");
	await page.locator("#exit-video-fullscreen").click();
	await page.locator("#video-lyrics-overlay").waitFor({ state: "hidden" });

	for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Later" }).click();
	await page.locator(".lyric-line.active").waitFor({ state: "detached" });
	const video = await page.locator(".player-frame").boundingBox();
	const lyrics = await page.locator("#video-lyrics").boundingBox();
	assert.ok(lyrics.x >= video.x + video.width, "the lyrics sit next to the video");

	await page.getByRole("button", { name: "Hide menu" }).click();
	assert.equal(await page.locator("aside.sidebar").isVisible(), false);
	await page.reload();
	assert.equal(await page.locator("aside.sidebar").isVisible(), false, "the choice is remembered");
	await page.getByRole("button", { name: "Show menu" }).click();
	assert.equal(await page.locator("aside.sidebar").isVisible(), true);
	assert.deepEqual(errors, []);
});

test("lyrics can be scrolled by hand and follow again after choosing a line", async (t) => {
	const app = express();
	app.use(express.static(path.join(__dirname, "../public")));
	app.get("/blank", (_req, res) => res.send('<div id="box" style="height:120px;overflow:auto"></div><progress></progress><p></p>'));
	const base = await serve(t, app);
	const browser = await chromium.launch();
	t.after(() => browser.close());
	const page = await browser.newPage();
	await page.goto(`${base}/blank`);
	await page.evaluate(async () => {
		const { renderSyncedLyrics } = await import("/radio-lyrics-view.mjs");
		window.time = 0;
		renderSyncedLyrics({
			lines: Array.from({ length: 40 }, (_, index) => ({ time: index, text: `Line ${index}` })),
			content: document.querySelector("#box"), progress: document.querySelector("progress"),
			status: document.querySelector("p"), elapsedTime: () => window.time, lineDelay: () => 0,
		});
	});
	const top = () => page.locator("#box").evaluate((box) => box.scrollTop);
	await page.locator("#box").hover();
	await page.mouse.wheel(0, 600);
	await page.waitForTimeout(300);
	const scrolled = await top();
	await page.evaluate(() => { window.time = 2; });
	await page.waitForTimeout(400);
	assert.equal(await top(), scrolled, "the next line does not pull the list back");

	await page.getByRole("button", { name: "Start sync at: Line 30" }).click();
	await page.waitForFunction(() => {
		const box = document.querySelector("#box").getBoundingClientRect();
		const line = document.querySelector('[aria-current="true"]');
		return line?.textContent === "Line 30" && Math.abs(line.getBoundingClientRect().top - box.top) < box.height;
	});
});
