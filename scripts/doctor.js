// npm run doctor: checks what Openly needs on this computer and says how to
// fix anything missing, in plain words. Reads only local files and talks
// only to local servers on 127.0.0.1. Never prints keys or saved secrets.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  endpoint,
  ready,
  verifyOllama,
  localModel,
} = require("../app/local-services");
const { defaults } = require("../app/providers");
const { localProviders } = require("../app/private");

const root = path.resolve(__dirname, "..");
const rows = [];
const add = (ok, what, fix) => rows.push({ ok, what, fix });

function userData() {
  const home = os.homedir();
  if (process.platform === "darwin")
    return path.join(home, "Library/Application Support/Openly");
  if (process.platform === "win32")
    return path.join(
      process.env.APPDATA || path.join(home, "AppData/Roaming"),
      "Openly",
    );
  return path.join(
    process.env.XDG_CONFIG_HOME || path.join(home, ".config"),
    "Openly",
  );
}
function preferences() {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(userData(), "preferences.json"), "utf8"),
    );
  } catch {
    return null;
  }
}
function whisperModels() {
  const dir = path.join(os.homedir(), ".cache/whisper");
  try {
    return fs.readdirSync(dir).filter((f) => /^ggml-.+\.bin$/.test(f));
  } catch {
    return [];
  }
}
function onPath(name) {
  return (process.env.PATH || "")
    .split(path.delimiter)
    .some((dir) => dir && fs.existsSync(path.join(dir, name)));
}

async function main() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  add(
    major > 22 || (major === 22 && minor >= 13),
    `Node.js ${process.versions.node}`,
    "Install Node.js 22.13 or newer from nodejs.org.",
  );
  const electron = path.join(root, "node_modules/electron");
  add(
    fs.existsSync(path.join(electron, "path.txt")),
    "Electron runtime",
    "Run: npm ci && node node_modules/electron/install.js",
  );

  const prefs = preferences();
  const provider = prefs?.provider || "ollama";
  const local = localProviders.includes(provider);
  add(
    !!prefs?.onboarded,
    prefs?.onboarded
      ? `Connection: ${provider}${local ? " (on this computer)" : " (cloud)"}`
      : "Openly hasn't been set up yet",
    "Start Openly and pick a connection in Settings.",
  );
  // A preference, not a fault: shown as a note, never counted as a problem.
  if (prefs)
    rows.push(
      prefs.privateMode === false
        ? {
            ok: local ? null : true,
            what: "Private mode is off",
            fix: "You use a local model, so you can turn Private mode back on in Settings → Preferences.",
          }
        : {
            ok: true,
            what: "Private mode is on: nothing leaves this computer",
          },
    );

  if (provider === "ollama" || !prefs) {
    const model = (local && prefs?.model) || defaults.ollama;
    let running = true;
    try {
      const res = await fetch(endpoint("ollama") + "/api/version", {
        redirect: "error",
        signal: AbortSignal.timeout(2000),
      });
      running = res.ok;
    } catch {
      running = false;
    }
    add(
      running,
      running ? "Ollama is running" : "Ollama isn't running",
      process.platform === "darwin"
        ? "Run: brew install ollama && brew services start ollama"
        : "Install Ollama from ollama.com and start it.",
    );
    if (running && localModel(model)) {
      let error = "";
      try {
        await verifyOllama(model);
      } catch (e) {
        error = e.message;
      }
      add(
        !error,
        error ? `Vision model ${model}: ${error}` : `Vision model ${model}`,
        `Run: ollama pull ${model}`,
      );
    }
  }

  const models = whisperModels();
  add(
    models.length > 0,
    models.length
      ? `Whisper models: ${models.join(", ")}`
      : "No Whisper model in ~/.cache/whisper",
    "Download ggml-large-v3-turbo.bin (best) or ggml-base.bin (small) from huggingface.co/ggerganov/whisper.cpp into ~/.cache/whisper.",
  );
  if (process.platform === "darwin")
    add(
      onPath("whisper-server"),
      "whisper-server installed",
      "Run: brew install whisper-cpp",
    );
  let speech = true;
  try {
    await ready("whisper");
  } catch {
    speech = false;
  }
  add(
    speech,
    speech
      ? `Voice server answering on ${endpoint("whisper")}`
      : "Voice server isn't running (typing still works)",
    "Run: npm run whisper (and keep that terminal open)",
  );

  if (process.platform === "darwin")
    rows.push({
      ok: null,
      what: "macOS permissions",
      fix: "Openly needs Microphone, Screen Recording and Accessibility. Settings → Permissions in Openly shows each one.",
    });

  const color = process.stdout.isTTY;
  const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  console.log("\nOpenly doctor\n");
  for (const { ok, what, fix } of rows) {
    const mark =
      ok === null ? paint(36, "i") : ok ? paint(32, "✓") : paint(31, "✗");
    console.log(` ${mark} ${what}`);
    if (!ok) console.log(`     ${fix}`);
  }
  const problems = rows.filter((r) => r.ok === false).length;
  console.log(
    problems
      ? `\n${problems} thing${problems === 1 ? "" : "s"} to fix.\n`
      : "\nEverything Openly needs is here.\n",
  );
  process.exitCode = problems ? 1 : 0;
}
main();
