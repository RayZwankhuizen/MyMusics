const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");
const { allowedHost } = require("../middleware/host");
const { blockedAddress, fetchStream } = require("../routes/stream-fetch");

test("only local and listed host names are accepted", () => {
	for (const host of ["127.0.0.1:6565", "192.0.2.10", "[::1]:6565", "localhost:6565", "mediabox", "music.local:6565", "nas.home.arpa"]) {
		assert.equal(allowedHost(host, ""), true, host);
	}
	for (const host of ["attacker.example:6565", "localhost.attacker.example", "127.0.0.1.attacker.example", ""]) {
		assert.equal(allowedHost(host, ""), false, host);
	}
	assert.equal(allowedHost("Music.Example.com:443", "other.test, music.example.com"), true);
});

test("the stream proxy refuses this server and link-local addresses", async (t) => {
	for (const address of ["127.0.0.1", "0.0.0.0", "169.254.169.254", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "fe80::1"]) {
		assert.equal(blockedAddress(address), true, address);
	}
	assert.equal(blockedAddress("93.184.216.34"), false);

	let requests = 0;
	const server = http.createServer((_req, res) => { requests++; res.end("secret"); });
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
	const { port } = server.address();
	for (const host of ["127.0.0.1", "localhost", "[::ffff:127.0.0.1]"]) {
		await assert.rejects(fetchStream(`http://${host}:${port}/`), /MyMusics server itself/, host);
	}
	assert.equal(requests, 0);

	process.env.MYMUSICS_ALLOW_LOCAL_STREAMS = "true";
	t.after(() => delete process.env.MYMUSICS_ALLOW_LOCAL_STREAMS);
	const response = await fetchStream(`http://127.0.0.1:${port}/`);
	assert.equal(await response.text(), "secret");
});
