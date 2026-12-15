const test = require("node:test");
const assert = require("node:assert/strict");
const {
  PrivateMode,
  allowed,
  loopback,
  requestHost,
} = require("../app/private");

test("only this computer and local files count as local", () => {
  for (const url of [
    "http://127.0.0.1:11434/api/chat",
    "http://localhost:8178/health",
    "ws://127.0.0.1:9060/live",
    "http://[::1]:8080/v1/models",
    "file:///Applications/x.html",
    "data:image/png;base64,AAAA",
    "devtools://devtools/bundled/x.html",
  ])
    assert.ok(allowed(url), url);
  for (const url of [
    "https://api.openai.com/v1/responses",
    "wss://generativelanguage.googleapis.com/ws",
    "https://github.com/x/releases/latest",
    "http://192.168.1.20:11434/api/chat",
    "http://127.0.0.1.evil.com/",
    "http://localhost.example.com/",
    "ftp://127.0.0.1/",
    "not a url",
  ])
    assert.equal(allowed(url), false, url);
  assert.ok(loopback("127.8.9.10"));
  assert.equal(loopback("10.0.0.1"), false);
});

test("request hosts are read from every http.request form", () => {
  assert.equal(requestHost(["https://api.openai.com/v1"]), "api.openai.com");
  assert.equal(requestHost([new URL("http://localhost:1/")]), "localhost");
  assert.equal(
    requestHost([{ hostname: "github.com", path: "/" }]),
    "github.com",
  );
  assert.equal(requestHost([{ host: "example.com:443" }]), "example.com");
  assert.equal(
    requestHost(["https://a.example/", { hostname: "ignored" }]),
    "a.example",
  );
  assert.equal(requestHost([{}]), "localhost");
});

function fakeNetwork() {
  const sent = [];
  const module = () => ({
    request: (...args) => (sent.push(["request", requestHost(args)]), "ok"),
    get: (...args) => (sent.push(["get", requestHost(args)]), "ok"),
  });
  const global = {
    fetch: async (input) => (sent.push(["fetch", String(input)]), "ok"),
  };
  return { sent, http: module(), https: module(), global };
}

test("while on, outside connections are refused before anything is sent", async () => {
  const net = fakeNetwork();
  const guard = new PrivateMode({ now: () => 1 });
  guard.install(net);
  guard.set(true);
  const seen = [];
  guard.onBlock((s) => seen.push(s.count));

  await assert.rejects(
    net.global.fetch("https://api.openai.com/v1/responses"),
    /Private mode blocked a connection to api\.openai\.com/,
  );
  await assert.rejects(
    net.global.fetch({ url: "https://openrouter.ai/api" }),
    /openrouter\.ai/,
  );
  assert.throws(
    () => net.https.request({ hostname: "github.com" }),
    /github\.com/,
  );
  assert.throws(() => net.http.get("http://example.com/"), /example\.com/);
  assert.equal(net.sent.length, 0, "nothing reached the network");

  assert.equal(await net.global.fetch("http://127.0.0.1:11434/api/tags"), "ok");
  assert.equal(net.http.request({ hostname: "127.0.0.1", port: 8178 }), "ok");
  assert.equal(net.sent.length, 2);

  const summary = guard.summary();
  assert.equal(summary.count, 4);
  assert.deepEqual(summary.recent, [
    "example.com",
    "github.com",
    "openrouter.ai",
    "api.openai.com",
  ]);
  assert.deepEqual(seen, [1, 2, 3, 4]);
});

test("while off, everything passes and nothing is recorded", async () => {
  const net = fakeNetwork();
  const guard = new PrivateMode();
  guard.install(net);
  guard.set(false);
  assert.equal(await net.global.fetch("https://api.openai.com/"), "ok");
  assert.equal(net.https.request("https://github.com/"), "ok");
  assert.equal(guard.summary().count, 0);
});

test("window and Electron net requests are cancelled through the session", () => {
  let listener;
  const session = {
    webRequest: { onBeforeRequest: (fn) => (listener = fn) },
  };
  const guard = new PrivateMode();
  guard.protect(session);
  guard.set(true);
  const decide = (url) => {
    let result;
    listener({ url }, (r) => (result = r));
    return result.cancel;
  };
  assert.equal(decide("https://fonts.googleapis.com/css"), true);
  assert.equal(decide("file:///app/bar.html"), false);
  assert.equal(decide("http://127.0.0.1:11434/api/tags"), false);
  guard.set(false);
  assert.equal(decide("https://fonts.googleapis.com/css"), false);
});
