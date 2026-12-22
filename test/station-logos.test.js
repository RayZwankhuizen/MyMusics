const assert = require("node:assert/strict");
const express = require("express");
const test = require("node:test");
const registerStationRoutes = require("../routes/stations");

test("references to logos that are not on this server are dropped", () => {
	const present = "/station-images/abc.png";
	const getStations = registerStationRoutes(express(), {
		storage: {
			readStations: () => ({ Jazz: [{ name: "A", url: "u", image: present }, { name: "B", url: "v", image: "/station-images/def.png" }] }),
			hasStationImage: (image) => image === present,
		},
	});
	assert.deepEqual(getStations().Jazz.map(({ image }) => image), [present, undefined]);
});
