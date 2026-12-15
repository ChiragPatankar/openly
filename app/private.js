// Private mode: nothing leaves this computer. Enforced, not promised.
//
// While it's on, every outgoing connection the app can make is checked:
//   - fetch() in the main process (model and gateway clients),
//   - http/https requests in the main process (WebSocket clients, updater),
//   - every request from app windows and Electron's net module (session).
// Only loopback addresses (this computer) and local files pass. Everything
// else is refused before a byte is sent, and recorded so you can see it.
const localProviders = ["ollama", "studio", "minicpm"];

function loopback(host) {
  const h = String(host || "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return (
    h === "localhost" ||
    h === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(h) ||
    /^::ffff:127(?:\.\d{1,3}){3}$/.test(h)
  );
}
const localSchemes = new Set([
  "file:",
  "data:",
  "blob:",
  "devtools:",
  "chrome:",
  "about:",
]);
function allowed(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return false;
  }
  if (localSchemes.has(u.protocol)) return true;
  if (["http:", "https:", "ws:", "wss:"].includes(u.protocol))
    return loopback(u.hostname);
  return false;
}
// The host an http(s).request(...) call is aimed at, from any of its forms.
function requestHost(args) {
  const [first, second] = args;
  if (typeof first === "string" || first instanceof URL) {
    try {
      return new URL(String(first)).hostname;
    } catch {
      return "";
    }
  }
  const options =
    first && typeof first === "object"
      ? first
      : second && typeof second === "object"
        ? second
        : {};
  return String(options.hostname || options.host || "localhost").replace(
    /:\d+$/,
    "",
  );
}
function hostOf(url) {
  try {
    return new URL(String(url)).host || String(url).slice(0, 60);
  } catch {
    return String(url).slice(0, 60);
  }
}

class PrivateMode {
  constructor({ now = () => Date.now(), limit = 50 } = {}) {
    this.enabled = false;
    this.blocked = [];
    this.count = 0;
    this.now = now;
    this.limit = limit;
    this.listeners = new Set();
  }
  set(enabled) {
    this.enabled = enabled === true;
  }
  record(target, via) {
    this.count++;
    this.blocked.unshift({ host: target, via, at: this.now() });
    this.blocked.length = Math.min(this.blocked.length, this.limit);
    for (const fn of this.listeners) fn(this.summary());
  }
  summary() {
    return {
      enabled: this.enabled,
      count: this.count,
      recent: [...new Set(this.blocked.map((b) => b.host))].slice(0, 5),
    };
  }
  onBlock(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  check(url, via) {
    if (!this.enabled || allowed(url)) return true;
    this.record(hostOf(url), via);
    return false;
  }
  error(target) {
    return Error(
      "Private mode blocked a connection to " +
        target +
        ". Nothing left this computer.",
    );
  }
  // Wrap the main process's network entry points. Safe to call once at start.
  install({ http, https, global = globalThis }) {
    const guard = this;
    if (typeof global.fetch === "function") {
      const original = global.fetch;
      global.fetch = function (input, init) {
        const url =
          typeof input === "string" || input instanceof URL
            ? String(input)
            : input?.url;
        if (!guard.check(url, "fetch"))
          return Promise.reject(guard.error(hostOf(url)));
        return original.call(this, input, init);
      };
    }
    for (const [mod, scheme] of [
      [http, "http:"],
      [https, "https:"],
    ]) {
      if (!mod) continue;
      for (const name of ["request", "get"]) {
        const original = mod[name];
        mod[name] = function (...args) {
          const host = requestHost(args);
          if (!guard.check(scheme + "//" + host + "/", name))
            throw guard.error(host);
          return original.apply(this, args);
        };
      }
    }
  }
  // Refuse requests from app windows and Electron's net module.
  protect(session) {
    session.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !this.check(details.url, "window") });
    });
  }
}
module.exports = {
  PrivateMode,
  allowed,
  loopback,
  requestHost,
  localProviders,
};
