const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

// Set before loading, so the test never touches real settings.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mymusics-settings-"));
process.env.MYMUSICS_DATA_DIR = dataDir;
const jellyfin = require("../jellyfin");

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

test("a saved Jellyfin key is never reused for another server address", () => {
	const saved = () => JSON.parse(fs.readFileSync(path.join(dataDir, "jellyfin-settings.json"), "utf8"));
	jellyfin.saveSettings({ url: "http://jellyfin.test:8096", apiKey: "secret", userId: "" });

	assert.throws(() => jellyfin.saveSettings({ url: "http://attacker.test", apiKey: "", userId: "" }), { status: 400 });
	assert.equal(saved().url, "http://jellyfin.test:8096");

	jellyfin.saveSettings({ url: "http://jellyfin.test:8096/", apiKey: "", userId: "abc" });
	assert.equal(saved().apiKey, "secret");

	jellyfin.saveSettings({ url: "http://other.test", apiKey: "new-key", userId: "" });
	assert.equal(saved().apiKey, "new-key");
});
