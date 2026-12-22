import { createHostParty } from "./party-host.mjs";
import { request } from "./manage-api.mjs";
import { button, row, youtubeId } from "./party-list.mjs";

const el = (selector) => document.querySelector(selector);
const audio = el("#party-audio");
let state = { enabled: false, passwordSet: false, current: null, items: [] };
let shown = "";
let playHere = false;
let loaded = null;
let endedId = "";
let advancing = false;
let youtube = null;
let youtubeLoading = null;
let searchRun = 0;

const say = (message) => { el("#party-status").textContent = message; };
const isHost = () => window.MyMusicsPlayback?.isHost === true;
const host = createHostParty({
	request, say,
	getPlayer: () => youtube,
	getCurrent: () => (playHere && loaded ? loaded : null),
	onFinished: (qid) => finished(qid),
	onTakenOver: () => {
		say("Something else started on the MyMusics host, so party playback stopped here.");
		setPlayHere(false);
	},
});

function setPlayHere(value) {
	playHere = value;
	el("#party-play-here").setAttribute("aria-pressed", String(value));
	void sync();
}

function renderOutput() {
	el("#party-play-here").textContent = isHost() ? "Play on the server" : "Play on this screen";
	el("#party-pause").hidden = !(isHost() && loaded?.source === "jellyfin");
}

async function call(path, method, body) {
	try {
		apply(await request(path, method, body));
		return true;
	} catch (error) {
		say(error.message);
		return false;
	}
}

function render() {
	el("#party-kind").value = state.kind || "music";
	el("#party-link").hidden = state.kind !== "youtube";
	renderOutput();
	const mode = el("#party-mode");
	mode.disabled = !state.passwordSet;
	mode.textContent = state.enabled ? "Turn party mode off" : "Turn party mode on";
	el("#party-now-title").textContent = state.current?.title || "Nothing yet";
	el("#party-now-artist").textContent = state.current?.artist || "";
	el("#party-count").textContent = `${state.items.length} ${state.items.length === 1 ? "song" : "songs"}`;
	el("#party-skip").disabled = !state.enabled || (!state.current && !state.items.length);
	el("#party-clear").disabled = !state.enabled || !state.items.length;
	el("#party-play-here").disabled = !state.enabled;
	el("#party-queue").replaceChildren(...state.items.map((item, index) => {
		const move = (position) => call(`/api/party/queue/${item.qid}`, "PATCH", { position });
		const up = button("↑", () => move(index - 1), `Move ${item.title} up`);
		up.disabled = index === 0;
		const down = button("↓", () => move(index + 1), `Move ${item.title} down`);
		down.disabled = index === state.items.length - 1;
		return row(item, [up, down, button("×", () => call(`/api/party/queue/${item.qid}`, "DELETE"), `Remove ${item.title}`)]);
	}));
	if (!state.passwordSet) say("Set a password under Manage → Password to use party mode.");
}

function apply(next) {
	state = next;
	const key = JSON.stringify(next);
	if (key !== shown) {
		shown = key;
		render();
	}
	void sync();
}

async function advance(from) {
	if (advancing) return;
	advancing = true;
	try {
		await call("/api/party/advance", "POST", { from });
	} finally {
		advancing = false;
	}
}

// Called when a song ends or cannot play. A failed request is retried by polling.
function finished(qid) {
	if (!playHere || loaded?.qid !== qid) return;
	endedId = qid;
	void advance(qid);
}

function stopPlayers() {
	loaded = null;
	audio.pause();
	audio.removeAttribute("src");
	audio.hidden = true;
	youtube?.stopVideo?.();
	el("#party-art").hidden = true;
	host.stop();
	el("#party-pause").hidden = true;
	el("#party-pause").textContent = "Pause";
}

function youtubePlayer() {
	if (youtube) return Promise.resolve(youtube);
	youtubeLoading ||= new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("YouTube did not load.")), 15_000);
		window.onYouTubeIframeAPIReady = () => {
			const player = new window.YT.Player("party-youtube", {
				playerVars: { playsinline: 1, origin: location.origin },
				events: {
					onReady: () => { clearTimeout(timer); youtube = player; resolve(player); },
					onStateChange: (event) => { if (event.data === window.YT.PlayerState.ENDED && loaded?.source === "youtube") finished(loaded.qid); },
					onError: (event) => {
						if (loaded?.source !== "youtube") return;
						say(`YouTube could not play “${loaded.title}” (error ${event.data}), so it was skipped.`);
						finished(loaded.qid);
					},
					onAutoplayBlocked: () => say("The browser blocked playback. Press play in the video."),
				},
			});
		};
		const script = document.createElement("script");
		script.src = "https://www.youtube.com/iframe_api";
		script.onerror = () => { clearTimeout(timer); reject(new Error("YouTube could not be loaded.")); };
		document.head.append(script);
	}).catch((error) => { youtubeLoading = null; throw error; });
	return youtubeLoading;
}

async function load(item) {
	stopPlayers();
	loaded = item;
	if (item.source === "jellyfin") {
		el("#party-art").src = item.thumbnail;
		el("#party-art").hidden = false;
		if (isHost()) {
			renderOutput();
			host.playMusic(item);
			return;
		}
		audio.hidden = false;
		audio.src = `/library/audio/${encodeURIComponent(item.id)}`;
		audio.play().catch(() => say("Press play to listen."));
		return;
	}
	try {
		const player = await youtubePlayer();
		// Another song may have been chosen while YouTube was loading.
		if (loaded !== item) return;
		// With host output the server plays the sound and this video is silent.
		if (isHost()) return host.playVideo(item);
		player.unMute?.();
		player.loadVideoById(item.id);
	} catch (error) {
		say(error.message);
		if (loaded === item) loaded = null;
	}
}

async function sync() {
	if (!playHere || !state.enabled) {
		if (loaded) stopPlayers();
		return;
	}
	const { current, items } = state;
	if (!current) {
		if (loaded) stopPlayers();
		if (items.length) await advance(null);
		return;
	}
	if (current.qid === endedId) await advance(current.qid);
	else if (current.qid !== loaded?.qid) await load(current);
}

audio.addEventListener("ended", () => finished(loaded?.qid));
audio.addEventListener("error", () => {
	if (loaded?.source !== "jellyfin" || !audio.getAttribute("src")) return;
	// The browser cannot decode this file: ask Jellyfin for MP3 once.
	if (!audio.src.includes("transcode=1")) {
		audio.src = `/library/audio/${encodeURIComponent(loaded.id)}?transcode=1`;
		audio.play().catch(() => {});
	} else finished(loaded.qid);
});

async function add(item) {
	if (await call("/api/party/queue", "POST", item)) say(`Added “${item.title}”.`);
}

el("#party-mode").addEventListener("click", () => call("/api/party", "PUT", { enabled: !state.enabled }));
el("#party-kind").addEventListener("change", async (event) => {
	el("#party-results").replaceChildren();
	await call("/api/party", "PUT", { kind: event.target.value });
});
el("#party-play-here").addEventListener("click", () => setPlayHere(!playHere));
el("#party-pause").addEventListener("click", async () => {
	el("#party-pause").textContent = (await host.togglePause()) ? "Resume" : "Pause";
});
window.addEventListener("mymusics:playback-target-change", () => {
	// Start the current song again on the newly chosen output.
	stopPlayers();
	renderOutput();
	void sync();
});
el("#party-skip").addEventListener("click", () => advance(state.current?.qid ?? null));
el("#party-clear").addEventListener("click", () => {
	if (confirm("Remove every waiting song?")) void call("/api/party/queue", "DELETE");
});

el("#party-search").addEventListener("submit", async (event) => {
	event.preventDefault();
	const run = ++searchRun;
	const source = state.kind === "youtube" ? "youtube" : "jellyfin";
	const query = new URLSearchParams({ q: el("#party-query").value.trim() });
	if (source === "jellyfin") query.set("type", "track");
	say("Searching…");
	try {
		const data = await request(source === "jellyfin" ? `/api/music/search?${query}` : `/api/videos/search?${query}`);
		if (run !== searchRun) return;
		const found = data.results.map((item) => ({
			...item,
			source,
			thumbnail: source === "jellyfin" ? item.art : item.thumbnail || `https://i.ytimg.com/vi/${item.id}/default.jpg`,
		}));
		el("#party-results").replaceChildren(...found.map((item) => row(item, [button("Add", () => add(item), `Add ${item.title}`)])));
		say(found.length ? "" : "Nothing found.");
	} catch (error) {
		if (run === searchRun) say(error.message);
	}
});

el("#party-link").addEventListener("submit", async (event) => {
	event.preventDefault();
	const id = youtubeId(el("#party-url").value.trim());
	if (!/^[\w-]{11}$/.test(id)) return say("Enter a YouTube video link.");
	// Titles need an API key; without one the link still plays.
	const details = await request(`/api/videos/details?ids=${id}`).catch(() => null);
	await add(details?.videos?.[0] ? { ...details.videos[0], source: "youtube", durationMs: details.videos[0].durationSeconds * 1000 } : { source: "youtube", id, title: "YouTube video" });
	event.target.reset();
});

async function showInvite() {
	if (!state.enabled || el("#party-qr").getAttribute("src")) return;
	const invite = await request("/api/party/invite").catch(() => null);
	if (!invite) return;
	el("#party-qr").src = invite.qr;
	el("#party-guest-url").textContent = invite.url;
}

async function poll() {
	try {
		apply(await request("/api/party"));
		el("#party-invite").hidden = !state.enabled;
		await showInvite();
	} catch (error) {
		if (/log in/i.test(error.message)) location.replace("/login.html?next=/party.html");
		else say(error.message);
	}
	setTimeout(poll, 2000);
}
poll();
