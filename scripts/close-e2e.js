// Opens TextEdit with a typed command, then closes it with "close it" and
// "close textedit", then opens and closes Chess, which is not on the
// built-in list, by name. Uses only apps this test started: it stops at
// once if TextEdit or Chess is already running. macOS only. Run through Launch Services so
// Electron's own permissions apply:
//   open -n -W -a "$PWD/node_modules/electron/dist/Electron.app" \
//     --args "$PWD/scripts/close-e2e.js"
const { app, BrowserWindow, ipcMain } = require("electron");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");

const lines = [];
const log = (...a) => (lines.push(a.join(" ")), console.log(a.join(" ")));
const out =
  process.env.CLOSE_E2E_OUT || path.join(os.tmpdir(), "close-e2e.txt");
const done = (code) => {
  fs.writeFileSync(out, lines.join("\n") + "\n");
  app.exit(code);
};
setTimeout(() => (log("FAIL timeout"), done(1)), 60000).unref();

const running = (name = "TextEdit") => {
  try {
    execFileSync("/usr/bin/pgrep", ["-x", name]);
    return true;
  } catch {
    return false;
  }
};
if (running() || running("Chess")) {
  log("SKIP TextEdit or Chess is already open; this test only closes its own.");
  done(2);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "close-e2e-"));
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
  await wait(1000);
  const status = () =>
    bar.webContents.executeJavaScript('$("answer").textContent');
  const say = async (text, until) => {
    await bar.webContents.executeJavaScript('$("answer").textContent=""');
    const start = performance.now();
    ipcMain.emit("command", { sender: bar.webContents }, text);
    let s = "";
    while (performance.now() - start < 10000) {
      s = await status();
      if (until.test(s)) break;
      await wait(20);
    }
    return { s, ms: Math.round(performance.now() - start) };
  };
  const check = (ok, text, r) =>
    log((ok ? "PASS " : "FAIL ") + text + " · " + r.ms + " ms · " + r.s);

  let r = await say("open textedit", /Done|Could|Paused/);
  for (let i = 0; i < 50 && !running(); i++) await wait(100);
  await wait(1200);
  check(running(), "open textedit", r);

  r = await say("close it", /Closed|still open|isn’t|Paused|Looking/);
  check(/Closed TextEdit/.test(r.s) && !running(), "close it", r);

  r = await say("close textedit", /Closed|still open|isn’t|Paused|Looking/);
  check(/TextEdit isn’t open/.test(r.s), "close textedit (not open)", r);

  r = await say("Open Chess.", /Done|Could|Paused|Looking/);
  for (let i = 0; i < 50 && !running("Chess"); i++) await wait(100);
  await wait(1500);
  check(running("Chess"), "open chess (not on the list)", r);
  r = await say("Close chess.", /Closed|still open|isn’t|won’t|Paused|Looking/);
  check(/Closed Chess/.test(r.s) && !running("Chess"), "close chess", r);

  for (const name of ["TextEdit", "Chess"])
    if (running(name))
      try {
        execFileSync("/usr/bin/killall", [name]);
      } catch {}
  done(lines.some((l) => l.startsWith("FAIL")) ? 1 : 0);
});
