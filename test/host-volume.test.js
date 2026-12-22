const assert = require("node:assert/strict");
const test = require("node:test");
const HostPlayer = require("../host-player");

test("volume levelling is added to host audio and can be switched while playing", async () => {
	const player = new HostPlayer({ normalize: true });
	const filters = [];
	player.decks.a.socket = { writable: true };
	player.decks.a.set = async (name, value) => filters.push([name, value]);
	const flat = { enabled: false, gains: [0, 0, 0, 0, 0] };
	assert.match(player.radioFilter(flat), /lavfi=\[dynaudnorm=[^,]+,astats/);
	player.activeDeck = "a";
	player.activeType = "video";
	await player.setNormalize(true);
	await player.setNormalize(false);
	assert.match(filters[0][1], /^lavfi=\[dynaudnorm/);
	assert.equal(filters[1][1], "");
	assert.doesNotMatch(player.musicFilter(flat), /dynaudnorm/);
});
