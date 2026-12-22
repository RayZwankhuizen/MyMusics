// Party playback through the MyMusics host (MPV). The page only controls it.
import { createYoutubeHostSync } from "./youtube-host-sync.mjs";

const states = { 1: "playing", 2: "paused", 3: "buffering", 5: "cued" };

export function createHostParty({ request, say, getPlayer, getCurrent, onFinished, onTakenOver }) {
	let music = null;
	let video = null;
	let paused = false;
	let chain = Promise.resolve();

	const setSession = (sessionId) => window.MyMusicsPlayback?.setHostSession(sessionId);
	const control = (action) => request("/api/host-player/control", "POST", { deck: "a", action });
	// One command at a time, so a slow start cannot overtake a later one.
	const queue = (task) => {
		chain = chain.then(task).catch((error) => say(`Host playback failed: ${error.message}`));
		return chain;
	};

	const videoSync = createYoutubeHostSync({
		snapshot() {
			const player = getPlayer();
			const state = states[player?.getPlayerState?.()];
			const active = Boolean(video && getCurrent() === video && state && player.getVideoData?.().video_id === video.id);
			return {
				active, videoId: video?.id, state,
				time: Math.max(0, Number(player?.getCurrentTime?.()) || 0),
				rate: player?.getPlaybackRate?.() || 1,
			};
		},
		async request(path, options) {
			const response = await fetch(path, options);
			const data = await response.json().catch(() => ({}));
			if (!response.ok) throw Object.assign(new Error(data.error || "Host playback failed."), { status: response.status });
			return data;
		},
		onSession: setSession,
		onPrepared: () => getPlayer()?.playVideo(),
		onError(error) {
			if (error.status === 409) return onTakenOver();
			say(`Host playback failed: ${error.message}`);
		},
	});

	function playMusic(item) {
		music = { item, started: false };
		paused = false;
		const mine = music;
		void queue(async () => {
			if (music !== mine) return;
			const result = await request("/api/host-player/music", "POST", { id: item.id, deck: "a", crossfade: false, volume: 100 });
			if (music !== mine) return;
			setSession(result.sessionId);
			mine.started = true;
		});
	}

	function playVideo(item) {
		video = item;
		const player = getPlayer();
		player.mute();
		player.cueVideoById(item.id);
	}

	function stop() {
		if (music) {
			music = null;
			setSession("");
			void queue(() => control("stop"));
		}
		if (video) {
			video = null;
			void videoSync.sync();
		}
	}

	async function togglePause() {
		const next = !paused;
		await queue(async () => {
			await control(next ? "pause" : "resume");
			paused = next;
		});
		return paused;
	}

	setInterval(() => {
		if (video) void videoSync.sync();
	}, 500);
	setInterval(async () => {
		const mine = music;
		if (!mine?.started) return;
		const status = await request("/api/host-player/status").catch(() => null);
		if (!status || music !== mine) return;
		if (status.activeType !== "music" || !status.decks.a.path?.includes(mine.item.id) && status.decks.a.path) return onTakenOver();
		const deck = status.decks.a;
		if (deck.ended || ["eof", "error"].includes(deck.endReason)) {
			mine.started = false;
			onFinished(mine.item.qid);
		}
	}, 1000);

	return Object.freeze({ playMusic, playVideo, stop, togglePause });
}
