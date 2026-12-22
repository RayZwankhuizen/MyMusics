const dns = require("node:dns");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const os = require("node:os");
const { Readable } = require("node:stream");

// Station addresses are user input. LAN streams are fine, but the proxy must not
// reach this server's own services or link-local addresses. BlockList also
// matches the IPv4-mapped IPv6 spelling of each IPv4 rule.
function blockedAddress(address) {
  const list = new net.BlockList();
  list.addSubnet("0.0.0.0", 8);
  list.addSubnet("127.0.0.0", 8);
  list.addSubnet("169.254.0.0", 16);
  list.addSubnet("224.0.0.0", 3);
  list.addAddress("::", "ipv6");
  list.addAddress("::1", "ipv6");
  list.addSubnet("fe80::", 10, "ipv6");
  list.addSubnet("ff00::", 8, "ipv6");
  for (const own of Object.values(os.networkInterfaces()).flat()) {
    list.addAddress(own.address.split("%")[0], net.isIPv6(own.address.split("%")[0]) ? "ipv6" : "ipv4");
  }
  return list.check(address, net.isIPv6(address) ? "ipv6" : "ipv4");
}

const refused = () => new Error("This stream address points to the MyMusics server itself.");

// Checked while connecting, so a name cannot resolve differently after the check.
function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true, family: options.family || 0, verbatim: true }, (error, addresses) => {
    if (error) return callback(error);
    if (addresses.some(({ address }) => blockedAddress(address))) return callback(refused());
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

function request(url, { headers, signal }, guard) {
  return new Promise((resolve, reject) => {
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      return reject(new Error("Only HTTP or HTTPS stream addresses are supported."));
    }
    const literal = url.hostname.replace(/^\[|\]$/g, "");
    // Node does not call lookup for an address that is already numeric.
    if (guard && net.isIP(literal) && blockedAddress(literal)) return reject(refused());
    const transport = url.protocol === "https:" ? https : http;
    const outgoing = transport.get(url, { agent: false, headers, signal, ...(guard ? { lookup: guardedLookup } : {}) }, resolve);
    outgoing.on("error", reject);
  });
}

// Like fetch for a stream, but with every connection and redirect checked.
async function fetchStream(value, options = {}) {
  const guard = process.env.MYMUSICS_ALLOW_LOCAL_STREAMS !== "true";
  let url = new URL(value);
  for (let redirects = 0; redirects <= 5; redirects++) {
    const incoming = await request(url, options, guard);
    const { statusCode: status, headers: received } = incoming;
    if ([301, 302, 303, 307, 308].includes(status) && received.location) {
      incoming.destroy();
      url = new URL(received.location, url);
      continue;
    }
    const headers = new Headers();
    for (const [name, content] of Object.entries(received)) {
      headers.set(name, Array.isArray(content) ? content.join(", ") : content);
    }
    const empty = [204, 205, 304].includes(status);
    if (empty) incoming.resume();
    return new Response(empty ? null : Readable.toWeb(incoming), { status, headers });
  }
  throw new Error("The stream redirected too many times.");
}

module.exports = { blockedAddress, fetchStream };
