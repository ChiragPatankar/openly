// Puts the pointer on the island, as clicking the mic leaves it, then says
// "scroll down" and "scroll up" and checks that a long test page in the
// middle of the screen moved. macOS only. Run through Launch Services so
// Electron's own permissions apply:
//   open -n -W -a "$PWD/node_modules/electron/dist/Electron.app" \
//     --args "$PWD/scripts/scroll-e2e.js"
const { app, BrowserWindow, ipcMain, screen } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");

const lines = [];
const log = (...a) => (lines.push(a.join(" ")), console.log(a.join(" ")));
const out =
  process.env.SCROLL_E2E_OUT || path.join(os.tmpdir(), "scroll-e2e.txt");
const done = (code) => {
  fs.writeFileSync(out, lines.join("\n") + "\n");
  app.exit(code);
};
setTimeout(() => (log("FAIL timeout"), done(1)), 60000).unref();

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scroll-e2e-"));
app.setPath("userData", dir);
app.getPreferredSystemLanguages = () => ["en-US"];
fs.writeFileSync(
  path.join(dir, "preferences.json"),
  JSON.stringify({ provider: "ollama", onboarded: true }),
);
require("../app/main");
const driver = require("../app/native");

app.whenReady().then(async () => {
  let bar;
  for (let i = 0; i < 200 && !bar; i++) {
    bar = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().endsWith("bar.html"),
    );
    await wait(50);
  }
  await wait(1000);
  const area = screen.getPrimaryDisplay().workArea;
  const page = new BrowserWindow({
    x: Math.round(area.x + area.width / 2 - 300),
    y: Math.round(area.y + area.height / 2 - 250),
    width: 600,
    height: 500,
    alwaysOnTop: true,
  });
  const rows = Array.from({ length: 300 }, (_, i) => `<p>Row ${i}</p>`);
  await page.loadURL(
    "data:text/html," + encodeURIComponent(`<body>${rows.join("")}</body>`),
  );
  page.show();
  await wait(800);
  const status = () =>
    bar.webContents.executeJavaScript('$("answer").textContent');
  const top = () => page.webContents.executeJavaScript("scrollY");
  bar.showInactive();
  if (process.env.SCROLL_DEBUG === "1") {
    const p = page.getBounds();
    driver.move({ x: p.x + 300, y: p.y + 250 });
    await wait(300);
    driver.scroll(600);
    await wait(600);
    log("DEBUG direct scroll over page → scrollY", await top());
    await page.webContents.executeJavaScript("scrollTo(0,0)");
  }
  for (const [text, expect] of [
    ["scroll down", (before, after) => after > before],
    ["scroll up", (before, after) => after < before],
  ]) {
    const b = bar.getBounds();
    driver.move({
      x: Math.round(b.x + b.width / 2),
      y: Math.round(b.y + b.height / 2),
    });
    await wait(300);
    const before = await top();
    await bar.webContents.executeJavaScript('$("answer").textContent=""');
    ipcMain.emit("command", { sender: bar.webContents }, text);
    let s = "";
    for (let i = 0; i < 100 && !/Done|Paused|Looking/.test(s); i++) {
      s = await status();
      await wait(30);
    }
    await wait(600);
    const after = await top();
    if (process.env.SCROLL_DEBUG === "1") {
      const c = screen.getCursorScreenPoint();
      log(`DEBUG pointer ${c.x},${c.y}`, JSON.stringify(page.getBounds()));
    }
    log(
      (expect(before, after) ? "PASS " : "FAIL ") +
        `${text} · page ${before} → ${after} · ${s}`,
    );
  }
  page.destroy();
  done(lines.some((l) => l.startsWith("FAIL")) ? 1 : 0);
});
