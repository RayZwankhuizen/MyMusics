const assert = require("node:assert/strict");
const test = require("node:test");

const settle = () => new Promise((resolve) => setImmediate(resolve));

function fakeAudio() {
	return {
		src: "",
		error: null,
		ended: false,
		plays: 0,
		pause() {},
		load() {},
		removeAttribute() {},
		async play() {
			this.plays++;
		},
	};
}

test("radio reconnects after a dropped stream, but not after a pause or station change", async (t) => {
	const { createRadioBrowserPlayback } = await import("../public/radio-browser-playback.mjs");
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const audio = fakeAudio();
	let generation = 1;
	const playback = createRadioBrowserPlayback({
		getAudio: () => audio,
		getGeneration: () => generation,
		setStatus: () => {},
		streamUrl: (url) => url,
		hlsPlayback: {},
		speechSuppressionDisabled: () => true,
		startSpeechDetection: () => {},
	});
	await playback.play({ url: "http://radio.test/live" }, false);

	audio.onerror();
	audio.onerror();
	t.mock.timers.tick(1000);
	await settle();
	assert.equal(audio.plays, 2);

	audio.onended();
	t.mock.timers.tick(1000);
	assert.equal(audio.plays, 2, "the second wait is longer");
	t.mock.timers.tick(1000);
	await settle();
	assert.equal(audio.plays, 3);

	audio.onpause();
	audio.onerror();
	t.mock.timers.tick(60_000);
	assert.equal(audio.plays, 3);

	// The pause button: no pause event arrives from a stream that already failed.
	playback.setPaused(false);
	await settle();
	assert.equal(audio.plays, 4, "play restarts a dropped stream");
	audio.onerror();
	playback.setPaused(true);
	t.mock.timers.tick(60_000);
	assert.equal(audio.plays, 4);

	playback.setPaused(false);
	await settle();
	audio.onerror();
	generation++;
	t.mock.timers.tick(60_000);
	assert.equal(audio.plays, 5);
});

test("an older music search cannot replace newer results", async () => {
	const { createMusicSearch } = await import("../public/music-search.mjs");
	const answers = [];
	const rendered = [];
	const element = { value: "all", textContent: "", replaceChildren() {} };
	const search = createMusicSearch({
		el: () => element,
		kindLabels: {},
		renderResults: (results) => rendered.push(results),
		fetchSearch: () => new Promise((resolve) => answers.push(resolve)),
	});
	const older = search("first");
	const newer = search("second");
	const answer = (title) => ({ ok: true, json: async () => ({ results: [title] }) });
	answers[1](answer("new"));
	answers[0](answer("old"));
	await Promise.all([older, newer]);
	assert.deepEqual(rendered, [["new"]]);
});

test("a queued track stays in the queue when it cannot start", async () => {
	const { createMusicPlaybackNavigation } = await import("../public/music-playback-navigation.mjs");
	const state = { queue: [{ id: "one" }, { id: "two" }] };
	let result = false;
	const { next } = createMusicPlaybackNavigation({
		state,
		playTrack: async () => result,
		fillQueue: async () => {},
		setStatus: () => {},
	});
	await next();
	assert.deepEqual(state.queue.map(({ id }) => id), ["one", "two"]);
	await next();
	assert.deepEqual(state.queue.map(({ id }) => id), ["two", "one"], "a second failure moves it back");
	result = undefined;
	await next();
	assert.deepEqual(state.queue.map(({ id }) => id), ["one"]);
});

test("skipping during an AutoDJ refill waits for the tracks", async (t) => {
	const { createMusicQueueOperations } = await import("../public/music-queue-operations.mjs");
	let answer;
	t.mock.method(globalThis, "fetch", () => new Promise((resolve) => { answer = resolve; }));
	const state = { queue: [], recent: [], configured: true, filling: false, autoDj: { seed: { id: "seed" }, mode: "" } };
	const { fillQueue } = createMusicQueueOperations({ state, el: () => null, renderQueue: () => {}, recentArtists: () => [] });

	const background = fillQueue();
	let queuedWhenReady;
	const skip = fillQueue(true).then(() => { queuedWhenReady = state.queue.length; });
	await settle();
	assert.equal(queuedWhenReady, undefined);
	answer({ ok: true, json: async () => ({ tracks: [{ id: "next" }] }) });
	await Promise.all([background, skip]);
	assert.equal(queuedWhenReady, 1);
});

test("genre counts are asked again after Jellyfin failed", async () => {
	const createJellyfinCatalog = require("../jellyfin-catalog");
	let failing = true;
	const catalog = createJellyfinCatalog({
		getJson: async (pathname) => {
			if (pathname === "/MusicGenres") return { Items: [{ Name: "Jazz" }] };
			if (failing) throw new Error("offline");
			return { TotalRecordCount: 3 };
		},
	});
	assert.equal((await catalog.api.allGenres())[0].trackCount, null);
	failing = false;
	assert.equal((await catalog.api.allGenres())[0].trackCount, 3);
});
