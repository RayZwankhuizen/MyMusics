const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");
const zlib = require("node:zlib");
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

test("the stream fetch gives up on a silent station and reads compressed replies", async (t) => {
	const server = http.createServer((req, res) => {
		if (req.url === "/silent") return;
		if (req.url === "/stall") return void res.write("start");
		assert.equal(req.headers.accept, "*/*");
		res.writeHead(200, { "Content-Encoding": "gzip" });
		res.end(zlib.gzipSync("#EXTINF:1,Artist - Title"));
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	process.env.MYMUSICS_ALLOW_LOCAL_STREAMS = "true";
	t.after(() => {
		delete process.env.MYMUSICS_ALLOW_LOCAL_STREAMS;
		server.closeAllConnections();
		server.close();
	});
	const base = `http://127.0.0.1:${server.address().port}`;

	await assert.rejects(fetchStream(`${base}/silent`, { idleTimeout: 100 }), /stopped sending/);
	const stalled = await fetchStream(`${base}/stall`, { idleTimeout: 100 });
	await assert.rejects(stalled.text());
	assert.equal(await (await fetchStream(`${base}/list`)).text(), "#EXTINF:1,Artist - Title");
});
