// Checks Private mode in the real app: every network route the app has is
// tried against outside hosts (all must be refused) and against Ollama on
// this computer (must work). No pointer or keyboard input.
//   node scripts/start.js scripts/private-e2e.js
const { app, BrowserWindow, net } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");

const results = [];
let failed = false;
const pass = (name, ok, detail = "") => {
  if (!ok) failed = true;
  results.push(
    (ok ? "PASS " : "FAIL ") + name + (detail ? " · " + detail : ""),
  );
  console.log(results.at(-1));
};
setTimeout(() => {
  pass("finished in time", false);
  app.exit(1);
}, 60000).unref();

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "private-e2e-"));
app.setPath("userData", dir);
app.getPreferredSystemLanguages = () => ["en-US"];
fs.writeFileSync(
  path.join(dir, "preferences.json"),
  JSON.stringify({
    provider: "ollama",
    onboarded: true,
    models: { ollama: "qwen3-vl:2b-instruct" },
  }),
);
require("../app/main");

const blocked = (e) => /Private mode blocked/.test(String(e?.message || e));
async function refused(name, attempt) {
  try {
    await attempt();
    pass(name, false, "connection went through");
  } catch (e) {
    pass(
      name,
      blocked(e) || /BLOCKED_BY_CLIENT/.test(e.message),
      e.message.slice(0, 90),
    );
  }
}

app.whenReady().then(async () => {
  let bar;
  for (let i = 0; i < 200 && !bar; i++) {
    bar = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().endsWith("bar.html"),
    );
    await wait(50);
  }
  await wait(1200);
  const run = (code) => bar.webContents.executeJavaScript(code);

  pass("on by default", (await run('sky.invoke("privacy")')).enabled === true);
  pass("lock badge shown", (await run('!$("lock").hidden')) === true);

  await refused("main fetch to api.openai.com", () =>
    fetch("https://api.openai.com/v1/models"),
  );
  await refused(
    "node https to github.com",
    () =>
      new Promise((resolve, reject) => {
        require("node:https")
          .get("https://github.com/", resolve)
          .on("error", reject);
      }),
  );
  await refused(
    "WebSocket to generativelanguage.googleapis.com",
    () =>
      new Promise((resolve, reject) => {
        const WebSocket = require("ws");
        const socket = new WebSocket(
          "wss://generativelanguage.googleapis.com/ws",
        );
        socket.on("open", resolve);
        socket.on("error", reject);
      }),
  );
  await refused("Electron net.fetch to example.com", () =>
    net.fetch("https://example.com/"),
  );
  await refused("app window loading example.com", async () => {
    const win = new BrowserWindow({ show: false });
    try {
      await win.loadURL("https://example.com/");
    } finally {
      win.destroy();
    }
  });
  await refused("bar page fetch to openrouter.ai (page policy or guard)", () =>
    run('fetch("https://openrouter.ai/api/v1/models").then(()=>"sent")').then(
      (v) => v,
      (e) => {
        throw Error("BLOCKED_BY_CLIENT " + e.message);
      },
    ),
  );

  try {
    const r = await fetch("http://127.0.0.1:11434/api/version");
    pass("Ollama on this computer still works", r.ok, await r.text());
  } catch (e) {
    pass("Ollama on this computer still works", false, e.message);
  }

  try {
    await run('sky.invoke("save", { provider: "gemini" })');
    pass("cloud connection can't be saved", false);
  } catch (e) {
    pass(
      "cloud connection can't be saved",
      /Private mode is on/.test(e.message),
    );
  }

  const summary = await run('sky.invoke("privacy")');
  pass(
    "blocked list is reported",
    summary.count >= 5,
    summary.count + " blocked: " + summary.recent.join(", "),
  );

  // What the bar and Preferences look like.
  const shots = process.env.PRIVATE_E2E_SHOTS;
  if (shots) {
    fs.writeFileSync(
      path.join(shots, "bar.png"),
      (await bar.webContents.capturePage()).toPNG(),
    );
    await run('$("gear").click()');
    await wait(700);
    await run('$("tabOptions").click()');
    await wait(500);
    fs.writeFileSync(
      path.join(shots, "preferences.png"),
      (await bar.webContents.capturePage()).toPNG(),
    );
    await run('$("back").click()');
  }

  await run('sky.invoke("privateMode", false)');
  try {
    await fetch("https://example.com/", { signal: AbortSignal.timeout(5000) });
    pass("turning it off allows connections again", true);
  } catch (e) {
    pass("turning it off allows connections again", !blocked(e), e.message);
  }

  fs.writeFileSync(
    process.env.PRIVATE_E2E_OUT || path.join(os.tmpdir(), "private-e2e.txt"),
    results.join("\n") + "\n",
  );
  app.exit(failed ? 1 : 0);
});
