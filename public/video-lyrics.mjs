// Lyrics for the YouTube page: a list under the video and an overlay in fullscreen.
import { renderPlainLyrics, renderSyncedLyrics } from "./radio-lyrics-view.mjs";

const openKey = "mymusics:video-lyrics";

const decode = (value) => String(value || "")
	.replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
	.replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&");

// The YouTube page's stand-ins while a title is still unknown.
const placeholder = /^(Loading (title|artist)…|Video title unavailable|Artist unavailable)$/;

// Turn a video title and channel name into an artist and a song title.
export function songFromVideo(videoTitle, channel) {
	const author = decode(channel).replace(/\s*-\s*Topic$/i, "").replace(/\s*(VEVO|Official)$/i, "").trim();
	const title = decode(videoTitle)
		.replace(/[([][^)\]]*\b(official|video|lyrics?|audio|remaster(ed)?|hd|4k|visuali[sz]er|(19|20)\d\d)\b[^)\]]*[)\]]/gi, "")
		.replace(/\s+/g, " ").trim();
	const split = title.match(/^(.+?)\s+[-–—|]\s+(.+)$/);
	if (split) return { artist: split[1].trim(), title: split[2].trim() };
	const by = title.match(/^(.+?)\s+by\s+(.+)$/i);
	const plain = (value) => value.toLocaleLowerCase().replaceAll("&", "and").replace(/[^\p{L}\p{N}]/gu, "");
	if (by && plain(by[2]) === plain(author)) return { artist: by[2].trim(), title: by[1].trim() };
	return { artist: author, title };
}

function seconds(value) {
	return String(value || "").replace(/s$/, "").split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

// Better Lyrics sends TTML: <p> is a line, <span> a word.
export function parseTtml(ttml) {
	const xml = new DOMParser().parseFromString(ttml, "application/xml");
	return [...xml.getElementsByTagName("p")].flatMap((line) => {
		const words = [];
		for (const node of line.childNodes) {
			if (node.nodeType === Node.TEXT_NODE && words.length) words.at(-1).text += node.textContent;
			// Background vocals sit in a span without its own begin time.
			else if (node.nodeType === Node.ELEMENT_NODE && node.getAttribute("begin")) {
				words.push({ time: seconds(node.getAttribute("begin")), text: node.textContent });
			}
		}
		const text = (words.length ? words.map((word) => word.text).join("") : line.textContent).trim();
		return text ? [{ time: seconds(line.getAttribute("begin")), text, words: words.length ? words : undefined }] : [];
	});
}

export function createVideoLyrics({ elapsedTime, root = document }) {
	const el = (selector) => root.querySelector(selector);
	const panel = el("#video-lyrics");
	const content = el("#video-lyrics-content");
	const status = el("#video-lyrics-status");
	const progress = el("#video-lyrics-progress");
	const source = el("#video-lyrics-source");
	const overlay = el("#video-lyrics-overlay");
	const delayValue = el("#video-lyrics-delay");
	let video = null;
	let loaded = "";
	let timer = null;
	let delay = 0;
	let request = 0;
	let overlayLine = -2;

	function reset(message) {
		request++;
		clearInterval(timer);
		timer = null;
		loaded = "";
		overlayLine = -2;
		content.replaceChildren();
		content.classList.remove("plain");
		content.removeAttribute("style");
		overlay.replaceChildren();
		progress.hidden = true;
		source.hidden = true;
		status.textContent = message;
	}

	function showOverlay(lines, active, time) {
		if (active !== overlayLine) {
			overlayLine = active;
			overlay.replaceChildren(...[lines[active], lines[active + 1]].map((line) => {
				const node = document.createElement("p");
				for (const word of line?.words || (line ? [{ text: line.text }] : [])) {
					const span = document.createElement("span");
					span.textContent = word.text;
					node.append(span);
				}
				return node;
			}));
		}
		lines[active]?.words?.forEach((word, index) => {
			overlay.firstChild.children[index].classList.toggle("sung", word.time + delay <= time);
		});
	}

	async function fetchJson(url) {
		const response = await fetch(url);
		return response.ok ? response.json() : null;
	}

	async function load() {
		if (!panel.open || !video) return;
		const key = [video.id, video.title, video.author].join("\n");
		if (key === loaded) return;
		if (!video.title || placeholder.test(video.title)) return reset("Waiting for the video title…");
		reset("Searching lyrics…");
		const pending = request;
		loaded = key;
		const song = songFromVideo(video.title, placeholder.test(video.author) ? "" : video.author);
		if (!song.artist || !song.title) {
			status.textContent = "No artist and title for this video.";
			return;
		}
		const query = new URLSearchParams(song);
		try {
			const words = await fetchJson(`/lyrics/words?${query}`);
			let lines = words ? parseTtml(words.ttml) : [];
			const found = lines.length ? words : await fetchJson(`/lyrics?${query}`);
			if (pending !== request) return;
			if (!lines.length && found?.syncedLyrics) lines = window.MyMusicsLyrics.parseSynced(found.syncedLyrics);
			if (!lines.length && !found?.plainLyrics) {
				status.textContent = `No lyrics found for ${song.artist} – ${song.title}.`;
				return;
			}
			source.textContent = `${found.source} · ${song.artist} – ${song.title}`;
			source.hidden = false;
			const options = { content, progress, status, elapsedTime, lineDelay: () => delay };
			timer = lines.length
				? renderSyncedLyrics({ ...options, lines, onTick: (active, time) => showOverlay(lines, active, time) })
				: renderPlainLyrics({ ...options, lyrics: found });
		} catch {
			if (pending !== request) return;
			loaded = "";
			status.textContent = "Lyrics are temporarily unavailable.";
		}
	}

	// A video often has an intro, so the text can be moved.
	for (const button of root.querySelectorAll("[data-video-lyrics-step]")) {
		button.addEventListener("click", () => {
			delay = Math.max(-60, Math.min(60, delay + Number(button.dataset.videoLyricsStep)));
			delayValue.textContent = delay ? `${Math.abs(delay)} s ${delay > 0 ? "later" : "earlier"}` : "on time";
		});
	}
	try { panel.open = localStorage.getItem(openKey) === "open"; } catch {}
	panel.addEventListener("toggle", () => {
		try { localStorage.setItem(openKey, panel.open ? "open" : "closed"); } catch {}
		void load();
	});

	function show(next) {
		if (next?.id !== video?.id) {
			delay = 0;
			delayValue.textContent = "on time";
			reset(next ? "Open to load lyrics." : "Choose a video to find lyrics.");
		}
		// Keep the channel name when a later update lacks it.
		video = next?.id ? { ...next, author: next.author || (next.id === video?.id ? video.author : "") } : null;
		void load();
	}

	return Object.freeze({ show });
}
