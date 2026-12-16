// Feeds a spoken clip into Openly's voice input, as the microphone would,
// and records every status the island shows. Needs the local Whisper server.
//   say -o /tmp/v.aiff "list my skills" &&
//     ffmpeg -i /tmp/v.aiff -ar 16000 -ac 1 -f s16le /tmp/v.pcm
//   open -n -W -a "$PWD/node_modules/electron/dist/Electron.app" \
//     --env VOICE_PCM=/tmp/v.pcm --args "$PWD/scripts/voice-e2e.js"
const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");

const lines = [];
const log = (...a) => (lines.push(a.join(" ")), console.log(a.join(" ")));
const out =
  process.env.VOICE_E2E_OUT || path.join(os.tmpdir(), "voice-e2e.txt");
const done = (code) => {
  fs.writeFileSync(out, lines.join("\n") + "\n");
  app.exit(code);
};
setTimeout(() => (log("FAIL timeout"), done(1)), 60000).unref();

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-e2e-"));
app.setPath("userData", dir);
app.getPreferredSystemLanguages = () => ["en-US"];
fs.writeFileSync(
  path.join(dir, "preferences.json"),
  JSON.stringify({
    provider: "ollama",
    onboarded: true,
    language: process.env.VOICE_LANGUAGE || "auto",
    models: { ollama: "qwen3-vl:2b-instruct" },
    wakeWord: process.env.VOICE_WAKE === "1",
  }),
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
  await wait(1500);
  const start = performance.now();
  const seen = [];
  const watch = setInterval(async () => {
    const s = await bar.webContents
      .executeJavaScript('$("answer").textContent')
      .catch(() => "");
    const shown = bar.isVisible() ? "visible" : "HIDDEN";
    if (shown !== seen.shown) {
      seen.shown = shown;
      log(Math.round(performance.now() - start) + " ms · island " + shown);
    }
    if (s && s !== seen.at(-1)) {
      seen.push(s);
      log(Math.round(performance.now() - start) + " ms · " + s);
    }
  }, 30);
  if (process.env.VOICE_FOCUS === "1") {
    // Like clicking the mic: Openly is the active app and the island has focus.
    app.focus({ steal: true });
    bar.show();
    bar.focus();
    await wait(300);
    log("island focused:", bar.isFocused());
  }
  // Start listening the way the mic button does, without a real microphone.
  const session = await bar.webContents.executeJavaScript(
    'sky.invoke("voice").then(s => s, e => ({ error: e.message }))',
  );
  log("voice session:", JSON.stringify(session));
  const rate = session?.rate || 16000;
  const block = rate / 25; // bytes in 20 ms of 16-bit mono audio
  const pcm = fs.readFileSync(process.env.VOICE_PCM);
  const silence = Buffer.alloc(block * 25);
  const audio = Buffer.concat([silence, pcm, silence, silence]);
  for (let i = 0; i + block <= audio.length; i += block) {
    ipcMain.emit("audio", {}, audio.subarray(i, i + block));
    await wait(20);
  }
  await wait(Number(process.env.VOICE_WAIT || 8000));
  clearInterval(watch);
  log("island focused at end:", bar.isFocused());
  log("final:", seen.at(-1) || "(nothing)");
  done(0);
});
