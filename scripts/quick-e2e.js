// Times a quick click ("click 7") in Calculator: accessibility lookup and a
// real click, no screenshot or model. macOS only. Run through Launch
// Services so Electron's own permissions apply:
//   open -n -W -a "$PWD/node_modules/electron/dist/Electron.app" \
//     --args "$PWD/scripts/quick-e2e.js"
const { app, BrowserWindow, ipcMain } = require("electron");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");

const lines = [];
const log = (...a) => (lines.push(a.join(" ")), console.log(a.join(" ")));
const out =
  process.env.QUICK_E2E_OUT || path.join(os.tmpdir(), "quick-e2e.txt");
const done = (code) => {
  fs.writeFileSync(out, lines.join("\n") + "\n");
  app.exit(code);
};
setTimeout(() => (log("FAIL timeout"), done(1)), 60000).unref();

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quick-e2e-"));
app.setPath("userData", dir);
app.getPreferredSystemLanguages = () => ["en-US"];
fs.writeFileSync(
  path.join(dir, "preferences.json"),
  JSON.stringify({ provider: "ollama", onboarded: true }),
);
require("../app/main");

app.whenReady().then(async () => {
  let bar;
  for (let i = 0; i < 200 && !bar; i++) {
    bar = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().endsWith("bar.html"),
    );
    await wait(50);
  }
  const status = () =>
    bar.webContents.executeJavaScript('$("answer").textContent');
  // Close Calculator at the end only if this test opened it.
  let wasOpen = true;
  try {
    execFileSync("/usr/bin/pgrep", ["-x", "Calculator"]);
  } catch {
    wasOpen = false;
  }
  execFileSync("/usr/bin/open", ["-a", "Calculator"]);
  await wait(1500);
  for (const [text, expect] of [
    ["click 7", /Clicked 7/],
    ["click Add", /Clicked Add/],
    ["click 3", /Clicked 3/],
  ]) {
    execFileSync("/usr/bin/open", ["-a", "Calculator"]);
    await wait(400);
    await bar.webContents.executeJavaScript('$("answer").textContent=""');
    const start = performance.now();
    ipcMain.emit("command", { sender: bar.webContents }, text);
    let s = "";
    while (performance.now() - start < 10000) {
      s = await status();
      if (/Clicked|Looking|Thinking|Couldn|Check|Start|Paused/.test(s)) break;
      await wait(10);
    }
    const ms = Math.round(performance.now() - start);
    log(
      (expect.test(s) ? "PASS " : "FAIL ") + text + " · " + ms + " ms · " + s,
    );
  }
  if (!wasOpen)
    try {
      execFileSync("/usr/bin/killall", ["Calculator"]);
    } catch {}
  done(lines.some((l) => l.startsWith("FAIL")) ? 1 : 0);
});
