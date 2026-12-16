// A/B check for numbered controls: asks the local vision model to press
// Calculator buttons, once with only the screenshot and once with the
// numbered control list, and scores which button each answer would hit.
// Nothing is clicked. Opens Calculator only if it isn't already running and
// quits it at the end. macOS only. Run through Launch Services so Electron's
// own Screen Recording and Accessibility permissions apply:
//   open -n -W -a "$PWD/node_modules/electron/dist/Electron.app" \
//     --args "$PWD/scripts/controls-e2e.js"
// CONTROLS_LIST=1 only prints the control list. CONTROLS_MODEL picks the
// Ollama model (default qwen3-vl:2b-instruct).
const { app, desktopCapturer, screen } = require("electron");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const { Guard } = require("../app/controls/guard");
const { hit } = require("../app/controls/map");
const { platformAccess } = require("../app/controls/platform");
const LocalVision = require("../app/local-vision");

const lines = [];
const log = (...a) => (lines.push(a.join(" ")), console.log(a.join(" ")));
const out =
  process.env.CONTROLS_E2E_OUT || path.join(os.tmpdir(), "controls-e2e.txt");
let opened = false;
const done = (code) => {
  if (opened) {
    try {
      execFileSync("/usr/bin/osascript", [
        "-e",
        'tell application "Calculator" to quit',
      ]);
    } catch {}
  }
  fs.writeFileSync(out, lines.join("\n") + "\n");
  app.exit(code);
};
setTimeout(() => (log("FAIL timeout"), done(1)), 900000).unref();

const running = () => {
  try {
    execFileSync("/usr/bin/pgrep", ["-x", "Calculator"]);
    return true;
  } catch {
    return false;
  }
};

// [request, accepted control names]
const all = [
  ["Press the seven key", ["7"]],
  ["Press plus", ["Add"]],
  ["Press the equals key", ["Equals"]],
  ["Clear the calculator", ["All Clear", "Clear"]],
  ["Press the percent key", ["Percent"]],
  ["Press the decimal point", ["Point", "Decimal"]],
  ["Make the number negative", ["Negate", "Change Sign"]],
  ["Press divide", ["Divide"]],
  ["Press the times key", ["Multiply"]],
  ["Press minus", ["Subtract"]],
  ["Press zero", ["0"]],
  ["Press the three key", ["3"]],
];
const tasks = process.env.CONTROLS_TASKS
  ? all.slice(0, Number(process.env.CONTROLS_TASKS))
  : all;

app.dock?.hide();
app.whenReady().then(async () => {
  if (running()) {
    log("SKIP Calculator is already open; this test only uses its own.");
    return done(2);
  }
  execFileSync("/usr/bin/open", ["-a", "Calculator"]);
  opened = true;
  await wait(2500);
  const display = screen.getPrimaryDisplay();
  const guard = new Guard({
    access: platformAccess(),
    bounds: () => display.bounds,
    read: async () => null,
    approve: async () => false,
    patchMatches: () => false,
    showLabel: () => {},
  });
  const items = await guard.map();
  log(`controls ${items.length}`);
  for (const [i, c] of items.entries())
    log(`  ${i + 1} ${c.role} "${c.name}" ${c.x},${c.y}`);
  if (process.env.CONTROLS_LIST === "1" || !items.length)
    return done(items.length ? 0 : 1);

  const { width, height } = display.size;
  const edge = Number(process.env.CONTROLS_EDGE) || 1440;
  const scale = Math.min(1, edge / Math.max(width, height));
  // A slightly different JPEG each time, so Ollama can't reuse the last
  // image and every request pays the real cost of reading a new screen.
  let shots = 0;
  const capture = async () => {
    const [source] = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: {
        width: Math.round(width * scale),
        height: Math.round(height * scale),
      },
    });
    return (
      "data:image/jpeg;base64," +
      source.thumbnail.toJPEG(70 + (shots++ % 9)).toString("base64")
    );
  };
  const model = process.env.CONTROLS_MODEL || "qwen3-vl:2b-instruct";

  async function trial(text, share) {
    let steps = null,
      error = null;
    const finished = new Promise((resolve) => {
      const vision = new LocalVision(null, {
        provider: "ollama",
        model,
        preferences: "",
        status: () => {},
        arm: () => {},
        cancel: () => {},
        frame: capture,
        observe: async (frame) => {
          const hint = await guard.observe(frame, share);
          if (process.env.CONTROLS_VERBOSE === "1" && hint)
            log(`  hint ${hint.length} chars`);
          return hint;
        },
        act: async (proposed) => {
          steps = proposed;
          vision.interrupt();
          resolve();
          return "";
        },
        done: (text) => ((error = "answered: " + text), resolve()),
        error: (message) => ((error = message), resolve()),
      });
      vision.ask(text);
    });
    const start = performance.now();
    await finished;
    const ms = Math.round(performance.now() - start);
    if (process.env.CONTROLS_VERBOSE === "1")
      log(`  steps ${JSON.stringify(steps)} ${error || ""}`);
    const step = steps?.find((s) => s.action.includes("click"));
    if (!step) return { ms, name: null, why: error || "no click" };
    let target = step;
    try {
      [target] = guard.resolve([step]);
    } catch (e) {
      return { ms, name: null, why: e.message };
    }
    if (target.x == null) return { ms, name: null, why: "no position" };
    const item = hit(items, target.x, target.y);
    return {
      ms,
      name: item?.name ?? null,
      why: item
        ? ""
        : `missed at ${Math.round(target.x)},${Math.round(target.y)}`,
      by: step.control != null ? "number" : "position",
    };
  }

  const score = { false: [0, 0], true: [0, 0] };
  for (const share of [false, true]) {
    log(share ? "\nWITH numbered controls" : "\nSCREENSHOT ONLY");
    for (const [text, names] of tasks) {
      const r = await trial(text, share);
      const ok = names.includes(r.name);
      score[share][0] += ok ? 1 : 0;
      score[share][1] += r.ms;
      log(
        `${ok ? "PASS" : "FAIL"} ${text} → ${r.name ?? "-"} ${r.by ? "(" + r.by + ")" : ""} ${r.why} ${r.ms} ms`,
      );
    }
  }
  const n = tasks.length;
  log(
    `\nRESULT ${model} at ${edge} px: screenshot only ${score.false[0]}/${n} (avg ${Math.round(score.false[1] / n)} ms), ` +
      `numbered controls ${score.true[0]}/${n} (avg ${Math.round(score.true[1] / n)} ms)`,
  );
  done(0);
});
