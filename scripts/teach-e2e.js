// End-to-end check of Teach it once with real screen capture, accessibility
// and input. It opens a small test window, teaches a two-click skill there,
// saves it through the review window, moves the buttons, then replays it.
//
// Run on macOS through Launch Services so Electron's own permissions apply:
//   open -n -W -a "$PWD/node_modules/electron/dist/Electron.app" \
//     --args "$PWD/scripts/teach-e2e.js"
// It moves the real pointer for about 20 seconds. Keep your hands off.
const { app, BrowserWindow, dialog, ipcMain, screen } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");

const report = [];
const log = (...args) => {
  const line = args.join(" ");
  report.push(line);
  console.log(line);
};
const outFile =
  process.env.TEACH_E2E_OUT || path.join(os.tmpdir(), "teach-e2e.txt");
function done(code) {
  fs.writeFileSync(outFile, report.join("\n") + "\n");
  app.exit(code);
}
process.on("uncaughtException", (e) => {
  log("FAIL", e.stack || e.message);
  done(1);
});
setTimeout(() => {
  log("FAIL timeout");
  done(1);
}, 90000).unref();

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "teach-e2e-"));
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
// Physical mouse buttons can't be pressed from a script. Feed the recorder a
// simulated button while the real pointer moves and real clicks are sent.
const driver = require("../app/native");
const fake = { left: false, right: false };
driver.buttons = () => ({ ...fake });
// Approve the one confirmation a skill run asks for.
dialog.showMessageBox = async () => ({ response: 0 });

require("../app/main");

const page = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font:16px -apple-system;background:#f5f7fb;color:#123}
#row{position:absolute;top:60px;left:40px;display:flex;gap:24px;transition:none}
button{font:inherit;padding:14px 26px;border-radius:10px;border:2px solid #345}
#alpha{background:#ffd166}#bravo{background:#06d6a0}
#log{position:absolute;bottom:20px;left:40px}
#box{position:absolute;top:130px;left:40px;width:240px;font:inherit;padding:8px}
</style></head><body>
<div id="row"><button id="alpha">Alpha</button><button id="bravo">Bravo</button></div>
<div id="log"></div>
<input id="box" aria-label="Message">
<script>window.clicks=[];for(const b of document.querySelectorAll("button"))
b.onclick=()=>{clicks.push(b.id);log.textContent=clicks.join(" ")};</script>
</body></html>`;

app
  .whenReady()
  .then(async () => {
    let bar;
    for (let i = 0; i < 200 && !bar; i++) {
      bar = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().endsWith("bar.html"),
      );
      await wait(50);
    }
    if (!bar) throw Error("Bar did not appear");
    const status = () =>
      bar.webContents.executeJavaScript('$("answer").textContent');
    const until = async (fn, what, ms = 15000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const v = await fn();
        if (v) return v;
        await wait(100);
      }
      throw Error(
        "Timed out waiting for " + what + " · status: " + (await status()),
      );
    };
    const command = (text) =>
      ipcMain.emit("command", { sender: bar.webContents }, text);

    const area = screen.getPrimaryDisplay().workArea;
    const play = new BrowserWindow({
      width: 520,
      height: 300,
      x: area.x + 80,
      y: area.y + 160,
      title: "Teach test",
      show: false,
    });
    play.teachable = true;
    await play.loadURL(
      "data:text/html;charset=utf-8," + encodeURIComponent(page),
    );
    play.show();
    // Bring the test app forward, or macOS spends the first click on that.
    app.focus({ steal: true });
    play.focus();
    await wait(800);
    const js = (code) => play.webContents.executeJavaScript(code);
    const center = async (id) => {
      const r = await js(
        `(()=>{const r=document.getElementById("${id}").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
      );
      const b = play.getContentBounds();
      return { x: Math.round(b.x + r.x), y: Math.round(b.y + r.y) };
    };
    async function userClick(id) {
      const p = await center(id);
      driver.move(p);
      await wait(120);
      fake.left = true;
      driver.click(p, "left", 1);
      await wait(60);
      fake.left = false;
      await wait(900);
    }

    log("1. Start teaching");
    command("watch me do test skill");
    await until(async () => /Teaching/.test(await status()), "teaching status");
    play.focus();
    await wait(1500); // let the recorder take a screenshot and control map

    log("2. Click Alpha, then Bravo");
    await userClick("alpha");
    await userClick("bravo");
    await userClick("box");
    const taught = await js("clicks.join(' ')");
    log("   test window saw:", taught);
    log("   status:", await status());
    if (taught !== "alpha bravo")
      throw Error("Clicks didn't reach the test window");

    log("3. Say done");
    command("done");
    const review = await until(
      () =>
        BrowserWindow.getAllWindows().find(
          (w) =>
            !w.isDestroyed() && w.webContents.getURL().endsWith("teach.html"),
        ),
      "review window",
    );
    await until(
      () =>
        review.webContents.executeJavaScript(
          'document.querySelectorAll("#steps li").length',
        ),
      "review steps",
    );
    const steps = await review.webContents.executeJavaScript(
      '[...document.querySelectorAll("#steps .label")].map(e=>e.textContent)',
    );
    log("   review shows:", JSON.stringify(steps));
    const thumbs = await review.webContents.executeJavaScript(
      'document.querySelectorAll("#steps img.thumb").length',
    );
    log("   pictures recorded:", thumbs);
    await review.webContents.executeJavaScript(
      `document.querySelector("[data-add=type]").click();
      const t = [...document.querySelectorAll("#steps textarea")].pop();
      t.value = "Hi {person}";
      t.dispatchEvent(new Event("input"));
      $("name").value = "test skill for {person}";
      $("name").oninput();
      $("save").click();`,
    );
    await until(() => review.isDestroyed(), "review to close after save");
    const files = fs.readdirSync(path.join(dir, "skills"));
    if (files.length !== 1) throw Error("Expected one saved skill: " + files);
    const saved = JSON.parse(
      fs.readFileSync(path.join(dir, "skills", files[0]), "utf8"),
    );
    log(
      "   saved:",
      saved.steps
        .map(
          (s) =>
            s.action +
            (s.control ? "[" + s.control.name + "]" : "") +
            (s.patch ? "+pic" : ""),
        )
        .join(", "),
    );

    log("4. Move the buttons and swap their order");
    await js(
      `clicks.length=0;log.textContent="";box.value="";row.style.top="170px";row.style.left="200px";row.style.flexDirection="row-reverse"`,
    );
    play.focus();
    await wait(700);
    {
      // Diagnostics: where does each recorded picture match on this screen?
      const { nativeImage } = require("electron");
      const { findPatch } = require("../app/teach");
      const frame = await bar.webContents.executeJavaScript('media("frame")');
      const image = nativeImage.createFromDataURL(frame);
      const size = image.getSize();
      if (process.env.TEACH_E2E_FRAME)
        fs.writeFileSync(process.env.TEACH_E2E_FRAME, image.toPNG());
      for (const [i, s] of saved.steps.slice(0, 2).entries()) {
        const patch = nativeImage.createFromDataURL(s.patch.data);
        const found = findPatch(
          { data: image.toBitmap(), ...size },
          { data: patch.toBitmap(), ...patch.getSize() },
          {
            near: {
              x: (s.x * size.width) / 1000 - 32,
              y: (s.y * size.height) / 1000 - 32,
            },
          },
        );
        const target = await center(i ? "bravo" : "alpha");
        const b = screen.getPrimaryDisplay().bounds;
        log(
          "   step " + (i + 1) + " match:",
          JSON.stringify({
            at: [
              Math.round((found.x * 1000) / size.width),
              Math.round((found.y * 1000) / size.height),
            ],
            score: Math.round(found.score * 10) / 10,
            expected: [
              Math.round(((target.x - b.x) * 1000) / b.width),
              Math.round(((target.y - b.y) * 1000) / b.height),
            ],
            frame: [size.width, size.height],
          }),
        );
      }
    }

    log("5. Say “show me test skill for Alex” (dry run)");
    await bar.webContents.executeJavaScript('$("answer").textContent=""');
    command("show me test skill for Alex");
    await until(
      async () => /Preview ·|Paused|Cancelled/.test(await status()),
      "preview to finish",
      40000,
    );
    log("   status:", await status());
    const previewClicks = await js("clicks.join(' ')");
    const previewTyped = await js("box.value");
    log(
      "   after preview, clicks:",
      JSON.stringify(previewClicks),
      "typed:",
      JSON.stringify(previewTyped),
    );
    if (previewClicks || previewTyped)
      throw Error("The dry run clicked or typed");
    if (!/all 3 targets found/.test(await status()))
      throw Error("The dry run missed a target");

    log("6. Say “do test skill”");
    const replayStart = performance.now();
    command("do test skill for Alex");
    await until(
      async () =>
        /Done · test skill|Paused|couldn|Cancelled/.test(await status()),
      "replay to end",
      40000,
    );
    log("   replay took:", Math.round(performance.now() - replayStart), "ms");
    log("   status:", await status());
    const replayed = await js("clicks.join(' ')");
    log("   test window saw:", replayed);
    const typed = await js("box.value");
    log("   text box has:", JSON.stringify(typed));
    const ok = replayed === "alpha bravo" && typed === "Hi Alex";
    log(ok ? "PASS" : "FAIL replay clicked: " + replayed + ", typed: " + typed);
    done(ok ? 0 : 1);
  })
  .catch((e) => {
    log("FAIL", e.message);
    done(1);
  });
