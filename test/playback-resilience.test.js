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

	audio.onplay();
	audio.onerror();
	generation++;
	t.mock.timers.tick(60_000);
	assert.equal(audio.plays, 3);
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
	result = undefined;
	await next();
	assert.deepEqual(state.queue.map(({ id }) => id), ["two"]);
});
