import { request } from "./manage-api.mjs";
import { button, row, youtubeId } from "./party-list.mjs";

const el = (selector) => document.querySelector(selector);
const say = (message) => { el("#guest-status").textContent = message; };
const youtubeImage = (id) => `https://i.ytimg.com/vi/${id}/default.jpg`;
let shown = "";
let playlists = null;
let searchRun = 0;
let kind = "";

function render(state) {
	el("#guest-party").hidden = !state.enabled;
	if (!state.enabled) return say("Party mode is off. Ask your host to turn it on.");
	if (kind !== state.kind) {
		kind = state.kind;
		searchRun++;
		el("#guest-results").replaceChildren();
		el("#guest-link").hidden = kind !== "youtube";
		el("#guest-playlist-picker").hidden = kind !== "youtube";
	}
	const key = JSON.stringify(state);
	if (key === shown) return;
	shown = key;
	el("#guest-now").textContent = state.current
		? `${state.current.title}${state.current.artist ? ` — ${state.current.artist}` : ""}`
		: "Nothing yet";
	const mine = state.items.filter((item) => item.mine).length;
	el("#guest-count").textContent = `${mine} of ${state.limit} yours`;
	el("#guest-queue").replaceChildren(...state.items.map((item) => {
		const line = row(item, []);
		line.classList.toggle("current", item.mine);
		return line;
	}));
}

function showResults(items) {
	el("#guest-results").replaceChildren(...items.map((item) => row(item, [button("Add", () => add(item), `Add ${item.title}`)])));
}

async function add(item) {
	try {
		render(await request("/api/guest/queue", "POST", item));
		say(`Added “${item.title}”.`);
	} catch (error) {
		say(error.message);
	}
}

async function loadPlaylists() {
	if (playlists) return;
	playlists = [];
	try {
		playlists = (await request("/api/videos/playlists")).playlists.filter((list) => list.items.length);
		el("#guest-playlists").append(...playlists.map((list) => new Option(list.name, list.id)));
	} catch {
		playlists = null;
	}
}

el("#guest-playlists").addEventListener("change", (event) => {
	const list = playlists?.find((entry) => entry.id === event.target.value);
	showResults((list?.items || []).map((item) => ({ ...item, source: "youtube", thumbnail: youtubeImage(item.id) })));
});

el("#guest-search").addEventListener("submit", async (event) => {
	event.preventDefault();
	const run = ++searchRun;
	const source = kind === "youtube" ? "youtube" : "jellyfin";
	const query = new URLSearchParams({ q: el("#guest-query").value.trim() });
	if (source === "jellyfin") query.set("type", "track");
	say("Searching…");
	try {
		const data = await request(source === "jellyfin" ? `/api/music/search?${query}` : `/api/videos/search?${query}`);
		if (run !== searchRun) return;
		showResults(data.results.map((item) => ({
			...item,
			source,
			thumbnail: source === "jellyfin" ? item.art : item.thumbnail || youtubeImage(item.id),
		})));
		say(data.results.length ? "" : "Nothing found.");
	} catch (error) {
		if (run !== searchRun) return;
		// A refused search here means the guest's search allowance is used up.
		const used = source === "youtube"
			? "No YouTube searches left for today. Pick from a playlist or paste a link."
			: "Too many searches. Try again in a few minutes.";
		say(/log in/i.test(error.message) ? used : error.message);
	}
});

el("#guest-link").addEventListener("submit", async (event) => {
	event.preventDefault();
	const id = youtubeId(el("#guest-url").value.trim());
	if (!/^[\w-]{11}$/.test(id)) return say("Enter a YouTube video link.");
	await add({ source: "youtube", id, title: "YouTube video" });
	event.target.reset();
});

async function poll() {
	try {
		const state = await request("/api/guest/party");
		render(state);
		if (state.enabled && state.kind === "youtube") await loadPlaylists();
	} catch (error) {
		say(error.message);
	}
	setTimeout(poll, 3000);
}
poll();
