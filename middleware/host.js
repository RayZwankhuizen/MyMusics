const net = require("node:net");
const os = require("node:os");

// Names that public DNS cannot hand out to another website.
const localSuffixes = [".localhost", ".local", ".lan", ".home", ".home.arpa", ".internal"];

function hostName(header) {
  const value = String(header).trim().toLowerCase();
  if (value.startsWith("[")) return value.slice(1, value.indexOf("]"));
  return value.split(":")[0].replace(/\.$/, "");
}

function allowedHost(header, extra = process.env.MYMUSICS_ALLOWED_HOSTS || "") {
  const name = hostName(header);
  if (net.isIP(name) || (name && !name.includes("."))) return true;
  if (localSuffixes.some((suffix) => name.endsWith(suffix))) return true;
  const listed = extra.split(",").map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  return listed.includes(name) || name === os.hostname().toLowerCase();
}

// Stops DNS rebinding: a website that points its own name at this server is refused.
function hostGuard(req, res, next) {
  // Browsers always send Host; a request without one cannot be a rebinding attack.
  if (req.headers.host === undefined || allowedHost(req.headers.host)) return next();
  res.status(421).json({ error: "Unknown host name. Add it to MYMUSICS_ALLOWED_HOSTS to use it." });
}

module.exports = { allowedHost, hostGuard };
