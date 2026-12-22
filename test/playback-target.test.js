const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../public/playback-target.js"), "utf8");
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("a failed MPV check keeps the saved host output", async () => {
	const saved = new Map([["mymusics:playback-target", "host"]]);
	let reply = () => Promise.reject(new Error("offline"));
	const listeners = {};
	const window = { addEventListener: (name, listener) => { listeners[name] = listener; }, dispatchEvent() {} };
	const storage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem() {} };
	vm.runInNewContext(source, {
		window, Event, localStorage: storage, sessionStorage: storage,
		document: { querySelector: () => null, documentElement: { classList: { contains: () => false } } },
		fetch: () => reply(), setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
	});
	await settle();
	assert.equal(window.MyMusicsPlayback.target, "host");

	reply = async () => ({ ok: true, json: async () => ({ installed: true }) });
	await listeners.focus();
	assert.equal(window.MyMusicsPlayback.isHost, true);

	reply = async () => ({ ok: true, json: async () => ({ installed: false }) });
	await listeners.focus();
	assert.equal(window.MyMusicsPlayback.isHost, false);
	assert.equal(saved.get("mymusics:playback-target"), "host");

	reply = async () => ({ ok: true, json: async () => ({ installed: true }) });
	await listeners.focus();
	assert.equal(window.MyMusicsPlayback.isHost, true, "the host returns without a reload");
});
