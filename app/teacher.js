// Teach it once: watches you do a task, lets you review it, then replays it
// by name. Recording polls the pointer and mouse buttons (no event tap, no
// keystroke logging). Skills stay in the app's user-data folder.
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const {
  BrowserWindow,
  ipcMain,
  dialog,
  nativeImage,
  screen,
} = require("electron");
const { hit } = require("./controls/map");
const { internal } = require("./commands");
const {
  intent,
  ClickDetector,
  findPatch,
  matchLimit,
  SkillStore,
  describe,
  blanks,
  fill,
  validateStep,
  similar,
  clickActions,
  maxSteps,
  skillKey,
} = require("./teach");
const run = promisify(execFile);
const mac = process.platform === "darwin";
const patchSize = 64;

async function frontApp() {
  if (!mac) return null;
  try {
    const { stdout: asn } = await run("/usr/bin/lsappinfo", ["front"], {
      timeout: 800,
    });
    const id = asn.trim();
    if (!/^ASN:[\w-]+:?$/.test(id)) return null;
    const { stdout } = await run(
      "/usr/bin/lsappinfo",
      ["info", "-only", "name", id],
      { timeout: 800 },
    );
    return (
      /"LSDisplayName"="([^"]{1,80})"/.exec(stdout)?.[1] ||
      /^"([^"]{1,80})"/m.exec(stdout)?.[1] ||
      null
    );
  } catch {
    return null;
  }
}
async function focusApp(name) {
  if (!mac) return;
  if (!name || /[/\\]/.test(name) || name.length > 80)
    throw Error("Invalid app name.");
  await run("/usr/bin/open", ["-a", name], { timeout: 5000 });
}

class Teacher {
  // deps: { dir, driver, bar, ownNames, media, map, act, mark, clearMarks,
  //         status, epoch, onSaved }
  constructor(deps) {
    this.deps = deps;
    this.store = new SkillStore(deps.dir);
    this.session = null;
    this.review = null;
  }
  get teaching() {
    return !!this.session;
  }
  supported() {
    return typeof this.deps.driver.buttons === "function";
  }
  // Wraps LocalCommands.match: a teaching intent becomes a single internal
  // step that act() routes here. Models can't produce it: the marker is a
  // Symbol, which never survives JSON.
  match(input) {
    if (typeof input !== "string") return null;
    const meaning = intent(input, {
      teaching: this.teaching,
      skills: this.teaching ? [] : this.store.list(),
    });
    return meaning ? { action: "teach", [internal]: meaning } : null;
  }
  handles(steps) {
    return steps?.length === 1 && !!steps[0]?.[internal];
  }
  async handle(step) {
    const meaning = step[internal];
    switch (meaning.kind) {
      case "start":
        return this.start(meaning.name);
      case "finish":
        return this.finish();
      case "cancel":
        this.stopRecording();
        return "Teaching cancelled. Nothing was saved.";
      case "ignore":
        return this.progress();
      case "list": {
        const names = this.store.list().map((s) => "“" + s.name + "”");
        return names.length
          ? "Your skills: " + names.join(", ")
          : "No skills yet. Say “watch me” to teach one.";
      }
      case "forget":
        this.store.remove(meaning.skill.name);
        return "Forgot “" + meaning.skill.name + "”.";
      case "run":
        return this.run(meaning.skill, meaning.values);
      case "preview":
        return this.run(meaning.skill, meaning.values, { preview: true });
    }
    throw Error("Unknown teaching command.");
  }

  // --- Recording ---------------------------------------------------------------

  // What the island shows while teaching: a red dot and the last few steps.
  showTeaching() {
    const steps = this.session?.steps || [];
    const labels = steps.map((s) =>
      s.placeholder ? "You typed something" : describe(s),
    );
    const shown = labels.slice(-4).map((label) => ({ label, state: "done" }));
    if (labels.length > 4)
      shown.unshift({ label: labels.length - 4 + " earlier", state: "more" });
    this.deps.progress?.({
      mode: "teach",
      title: "Watching" + (this.session?.name ? " · " + this.session.name : ""),
      count: steps.length + (steps.length === 1 ? " step" : " steps"),
      steps: shown.length
        ? shown
        : [{ label: "Do the task. Each click becomes a step.", state: "more" }],
      hint: "Say or type “done” when finished",
    });
  }
  progress() {
    const n = this.session?.steps.length || 0;
    return (
      "Teaching · " +
      n +
      (n === 1 ? " step" : " steps") +
      " · say or type “done” when finished"
    );
  }
  start(name) {
    if (!this.supported())
      throw Error("Teaching works on macOS and Windows for now.");
    if (this.review && !this.review.isDestroyed()) this.review.close();
    if (this.session) return this.progress();
    const session = (this.session = {
      name,
      steps: [],
      detector: new ClickDetector(),
      latest: { frame: null, map: [], app: null },
      pressed: null,
      typed: false,
    });
    session.poll = setInterval(() => this.sample(session), 16);
    this.showTeaching();
    this.refresh(session);
    return this.progress();
  }
  // Keep a recent screenshot, control map and front app, so a click is
  // described by what was on screen just before you pressed.
  async refresh(session) {
    while (this.session === session) {
      if (!session.pressed) {
        try {
          const [frame, map, app] = await Promise.all([
            this.deps.media("frame"),
            this.deps.map().catch(() => []),
            frontApp(),
          ]);
          if (this.session !== session) return;
          if (!session.pressed) session.latest = { frame, map, app };
        } catch {
          // The next round tries again. A failed capture never records input.
        }
      }
      await delay(300);
    }
  }
  ownWindowAt(point) {
    return BrowserWindow.getAllWindows().some((w) => {
      // `teachable` lets the end-to-end test record clicks in its own window.
      if (
        w.isDestroyed() ||
        !w.isVisible() ||
        w.teachable ||
        w === this.deps.overlay?.()
      )
        return false;
      const b = w.getBounds();
      return (
        point.x >= b.x &&
        point.y >= b.y &&
        point.x < b.x + b.width &&
        point.y < b.y + b.height
      );
    });
  }
  sample(session) {
    if (this.session !== session) return;
    const point = screen.getCursorScreenPoint();
    const bounds = screen.getPrimaryDisplay().bounds;
    let buttons;
    try {
      buttons = this.deps.driver.buttons();
    } catch {
      return;
    }
    if (this.deps.driver.typing?.() && !this.deps.bar()?.isFocused())
      session.typed = true;
    const event = session.detector.feed({
      x: ((point.x - bounds.x) * 1000) / bounds.width,
      y: ((point.y - bounds.y) * 1000) / bounds.height,
      left: buttons.left,
      right: buttons.right,
      at: performance.now(),
    });
    if (!event) return;
    if (event.type === "press") {
      session.pressed = {
        context: session.latest,
        ignore:
          this.ownWindowAt(point) ||
          event.x < 0 ||
          event.y < 0 ||
          event.x >= 1000 ||
          event.y >= 1000,
      };
      return;
    }
    const pressed = session.pressed;
    session.pressed = null;
    if (!pressed || pressed.ignore) return;
    if (event.type === "drag") {
      this.deps.status("Drags aren’t recorded yet. Click instead.");
      return;
    }
    // Don't pause polling while the click is described: the second press of a
    // double-click can follow within a few hundred milliseconds.
    this.record(session, event, pressed.context).catch(() => {});
  }
  async record(session, event, context) {
    if (event.type === "double") {
      // The first click of the pair was already recorded. Upgrade it.
      const last = session.steps.at(-1);
      if (last && last.action === "click") last.action = "double_click";
      this.deps.status(this.progress());
      this.showTeaching();
      return;
    }
    if (session.steps.length >= maxSteps) {
      this.deps.status("That’s the most steps a skill can hold. Say “done”.");
      return;
    }
    if (session.typed) {
      session.steps.push({ action: "type", text: "", placeholder: true });
      session.typed = false;
    }
    const x = Math.round(event.x),
      y = Math.round(event.y);
    const step = {
      action: event.button === "right" ? "right_click" : "click",
      x,
      y,
    };
    const control = hit(context.map || [], x, y);
    if (control) step.control = { name: control.name, role: control.role };
    if (context.frame) {
      const image = nativeImage.createFromDataURL(context.frame);
      const { width, height } = image.getSize();
      if (width && height) {
        const w = Math.min(patchSize, width),
          h = Math.min(patchSize, height);
        const left = Math.min(
          width - w,
          Math.max(0, Math.round((x * width) / 1000 - w / 2)),
        );
        const top = Math.min(
          height - h,
          Math.max(0, Math.round((y * height) / 1000 - h / 2)),
        );
        step.patch = {
          data: image
            .crop({ x: left, y: top, width: w, height: h })
            .toDataURL(),
          width: w,
          height: h,
        };
      }
    }
    session.steps.push(step);
    const index = session.steps.length;
    // The app that ends up in front received the click (a click can switch apps).
    await delay(250);
    const app = await frontApp();
    if (app && !this.deps.ownNames.includes(app)) step.app = app;
    else if (context.app && !this.deps.ownNames.includes(context.app))
      step.app = context.app;
    this.deps.mark({
      action: "label",
      text: String(index),
      x,
      y,
    });
    this.deps.status(this.progress());
    this.showTeaching();
  }
  stopRecording() {
    const session = this.session;
    if (!session) return null;
    this.deps.progress?.(null);
    clearInterval(session.poll);
    this.session = null;
    return session;
  }
  finish() {
    const session = this.stopRecording();
    if (!session) return "Not teaching right now. Say “watch me” to start.";
    const steps = [];
    let app = null;
    const recorded = session.steps.slice();
    while (recorded.at(-1)?.placeholder) recorded.pop();
    for (const step of recorded) {
      if (clickActions.includes(step.action) && step.app && step.app !== app) {
        steps.push({ action: "focus_app", app: step.app });
        app = step.app;
      }
      steps.push(step);
    }
    if (!steps.length)
      return "Nothing was recorded. Say “watch me” to try again.";
    this.openReview({ name: session.name, steps });
    return "Review your steps, name the skill and save it.";
  }

  // --- Review window -------------------------------------------------------------

  openReview(draft) {
    // Unregister the previous window's handlers now: its "closed" event comes
    // later, after this window has registered the same channels.
    this.unbind?.();
    if (this.review && !this.review.isDestroyed()) this.review.destroy();
    const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
    const win = (this.review = new BrowserWindow({
      width: 460,
      height: 600,
      x: Math.round(x + width / 2 - 230),
      y: Math.round(y + height / 2 - 300),
      frame: false,
      resizable: true,
      show: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      backgroundColor: "#09090b",
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        preload: path.join(__dirname, "teach-preload.js"),
      },
    }));
    win.setAlwaysOnTop(true, "floating");
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    const trusted = (event) =>
      !win.isDestroyed() &&
      event.sender === win.webContents &&
      event.senderFrame === win.webContents.mainFrame;
    const load = (event) =>
      trusted(event)
        ? {
            name: draft.name,
            steps: draft.steps.map((s) => ({ ...s, label: describe(s) })),
          }
        : null;
    const save = (event, skill) => {
      if (!trusted(event)) return { error: "Not allowed." };
      try {
        const steps = (skill?.steps || []).map((s, i) => {
          // Keep the recorded picture and control. The page may only change
          // text, delete steps or add simple ones.
          const original =
            Number.isInteger(s?.from) && draft.steps[s.from]
              ? draft.steps[s.from]
              : null;
          if (original && clickActions.includes(original.action))
            return validateStep(original);
          if (s?.placeholder || (s?.action === "type" && !s.text))
            throw Error(
              "Fill in or delete the typing at step " + (i + 1) + ".",
            );
          return validateStep(s);
        });
        const saved = this.store.save({ name: skill?.name, steps });
        setImmediate(() => !win.isDestroyed() && win.destroy());
        this.deps.status(
          "Saved “" + saved.name + "”. Say “do " + saved.name + "” to run it.",
        );
        this.deps.onSaved?.(saved);
        return { ok: true };
      } catch (e) {
        return { error: e.message };
      }
    };
    const cancel = (event) => {
      if (!trusted(event)) return;
      win.destroy();
      this.deps.status("Teaching cancelled. Nothing was saved.");
    };
    const label = (event, step) => {
      if (!trusted(event)) return "";
      try {
        return describe(validateStep(step));
      } catch (e) {
        return e.message;
      }
    };
    ipcMain.handle("teach:load", load);
    ipcMain.handle("teach:save", save);
    ipcMain.handle("teach:describe", label);
    ipcMain.on("teach:cancel", cancel);
    const unbind = (this.unbind = () => {
      if (this.unbind !== unbind) return;
      this.unbind = null;
      ipcMain.removeHandler("teach:load");
      ipcMain.removeHandler("teach:save");
      ipcMain.removeHandler("teach:describe");
      ipcMain.off("teach:cancel", cancel);
    });
    win.on("closed", () => {
      unbind();
      if (this.review === win) this.review = null;
    });
    win.once("ready-to-show", () => {
      win.show();
      win.focus();
    });
    win.loadFile(path.join(__dirname, "teach.html"));
  }

  // --- Replay --------------------------------------------------------------------

  // Find where a recorded click belongs on the current screen: by its
  // accessibility name first, then by its picture. Never fall back to a
  // blind click at the old position.
  async locate(step, { keepMarks = false } = {}) {
    if (!keepMarks) this.deps.clearMarks();
    if (step.control) {
      const items = await this.deps.map().catch(() => []);
      const name = step.control.name.toLowerCase();
      const matches = items.filter(
        (i) => i.role === step.control.role && i.name.toLowerCase() === name,
      );
      if (matches.length === 1)
        return { x: matches[0].x, y: matches[0].y, via: "name" };
    }
    if (step.patch) {
      const frame = await this.deps.media("frame");
      const image = nativeImage.createFromDataURL(frame);
      const patch = nativeImage.createFromDataURL(step.patch.data);
      const size = image.getSize(),
        psize = patch.getSize();
      if (size.width && psize.width) {
        const found = findPatch(
          { data: image.toBitmap(), ...size },
          { data: patch.toBitmap(), ...psize },
          {
            near: {
              x: (step.x * size.width) / 1000 - psize.width / 2,
              y: (step.y * size.height) / 1000 - psize.height / 2,
            },
          },
        );
        if (found && found.score < matchLimit)
          return {
            x: Math.max(0, Math.min(999, (found.x * 1000) / size.width)),
            y: Math.max(0, Math.min(999, (found.y * 1000) / size.height)),
            via: "picture",
          };
      }
    }
    return null;
  }
  async confirm(skill) {
    const lines = skill.steps.map((s, i) => i + 1 + ". " + describe(s));
    const { response } = await dialog.showMessageBox({
      type: "question",
      buttons: ["Run", "Cancel"],
      defaultId: 0,
      cancelId: 1,
      message: "Run “" + skill.name + "”?",
      detail:
        lines.slice(0, 14).join("\n") +
        (lines.length > 14 ? "\n…" : "") +
        "\n\nMove the mouse or press Esc to stop at any time.",
    });
    return response === 0;
  }
  async run(saved, values = {}, { preview = false } = {}) {
    // Fill in the blanks you said: "do send report to Alex".
    const skill = {
      ...saved,
      name: fill(saved.name, values),
      steps: saved.steps.map((s) =>
        s.action === "type" ? { ...s, text: fill(s.text, values) } : s,
      ),
    };
    const missing = skill.steps.flatMap((s) =>
      s.action === "type" ? blanks(s.text) : [],
    );
    if (missing.length)
      throw Error(
        "Say what goes in {" +
          missing[0] +
          "}, like “do " +
          saved.name.replace(/\{[^{}]+\}/g, "…") +
          "”.",
      );
    if (this.teaching) return this.progress();
    // A preview only points, so it needs no confirmation.
    if (!preview && !(await this.confirm(skill))) return "Cancelled.";
    // The dialog can leave the bar focused, which reads as "you took control".
    await this.deps.release?.();
    const token = this.deps.epoch();
    const stopped = () => this.deps.epoch() !== token;
    // Between steps, a pointer that moved on its own or a key press means
    // you took over. Each action checks during itself; this covers the pauses.
    let rest = screen.getCursorScreenPoint();
    const takeover = () => {
      const now = screen.getCursorScreenPoint();
      if (
        Math.hypot(now.x - rest.x, now.y - rest.y) > 12 ||
        this.deps.driver.typing?.()
      )
        throw Error("Paused · You took control");
    };
    const pause = async (ms) => {
      rest = screen.getCursorScreenPoint();
      for (let left = ms; left > 0; left -= 50) {
        await delay(Math.min(50, left));
        if (stopped()) throw Error("Cancelled");
        takeover();
      }
    };
    // Move on as soon as the screen stops changing, instead of a fixed wait.
    // Too early is safe: finding the next target retries while it's absent.
    const thumb = async () =>
      nativeImage
        .createFromDataURL(await this.deps.media("frame"))
        .resize({ width: 160 })
        .toBitmap();
    const settle = async (max = 1500) => {
      rest = screen.getCursorScreenPoint();
      const start = performance.now();
      let previous = null,
        steady = 0;
      while (performance.now() - start < max) {
        await delay(50);
        if (stopped()) throw Error("Cancelled");
        takeover();
        const current = await thumb().catch(() => null);
        if (previous && current && similar(previous, current)) {
          if (++steady >= 2) return;
        } else steady = 0;
        previous = current;
      }
    };
    const front = async (app, max = 2000) => {
      const start = performance.now();
      while (performance.now() - start < max) {
        if ((await frontApp()) === app) return;
        await pause(80);
      }
    };
    const total = skill.steps.length;
    // The island lists a window of steps around the current one.
    const showRun = (current, finished = false) => {
      const from = Math.max(0, Math.min(current - 2, total - 5));
      const steps = skill.steps.slice(from, from + 5).map((s, k) => ({
        label: describe(s),
        state:
          finished || from + k < current
            ? "done"
            : from + k === current
              ? "now"
              : "",
      }));
      if (from + 5 < total)
        steps.push({ label: total - from - 5 + " more", state: "more" });
      this.deps.progress?.({
        mode: "run",
        title:
          (preview ? "Preview · " : "") +
          skill.name +
          (finished ? " · done" : ""),
        count: finished ? "✓" : current + 1 + " / " + total,
        done: finished ? total : current,
        total,
        steps,
        hint: finished
          ? ""
          : preview
            ? "Showing each step. Nothing is clicked or typed."
            : "Move the mouse or press Esc to stop",
        finished,
      });
    };
    let last = null;
    const unseen = [];
    for (const [i, step] of skill.steps.entries()) {
      if (stopped()) throw Error("Cancelled");
      const label = describe(step);
      this.deps.status(
        skill.name + " · " + (i + 1) + "/" + total + " · " + label,
      );
      showRun(i);
      if (step.action === "focus_app") {
        await focusApp(step.app);
        await front(step.app);
        await settle(1000);
        continue;
      }
      if (step.action === "wait") {
        if (!preview) await pause(step.seconds * 1000);
        continue;
      }
      if (preview && (step.action === "type" || step.action === "press")) {
        // Show what would be typed next to the last target, then move on.
        if (last)
          this.deps.mark({
            action: "label",
            text: i + 1 + " · " + label,
            x: last.x,
            y: Math.min(990, last.y + 40),
          });
        await pause(800);
        continue;
      }
      if (preview) {
        const target = await this.locate(step, { keepMarks: true });
        if (target) {
          last = target;
          this.deps.mark({
            action: "label",
            text: String(i + 1),
            x: target.x,
            y: target.y,
          });
        } else unseen.push(i + 1);
        await pause(900);
        continue;
      }
      if (step.action === "type" || step.action === "press") {
        await this.deps.act([{ action: step.action, text: step.text }]);
        await settle(800);
        continue;
      }
      let target = null;
      // A window may still be opening. Look a few times before giving up.
      for (let attempt = 0; attempt < 4 && !target; attempt++) {
        if (attempt) await pause(500);
        if (stopped()) throw Error("Cancelled");
        target = await this.locate(step);
      }
      if (!target)
        throw Error(
          "Paused at step " +
            (i + 1) +
            ": couldn’t find " +
            label.replace(/^(?:Double-|Right-)?[Cc]lick /, "") +
            ". Nothing else was clicked.",
        );
      if (stopped()) throw Error("Cancelled");
      this.deps.mark({
        action: "label",
        text: String(i + 1),
        x: target.x,
        y: target.y,
      });
      await pause(100);
      await this.deps.act([{ action: step.action, x: target.x, y: target.y }]);
      await settle();
    }
    showRun(total, true);
    if (preview) {
      const clicks = skill.steps.filter((s) =>
        clickActions.includes(s.action),
      ).length;
      return unseen.length
        ? "Preview · found " +
            (clicks - unseen.length) +
            " of " +
            clicks +
            " targets. Step " +
            unseen.join(", ") +
            " isn’t on screen yet. It may appear after an earlier click."
        : "Preview · all " +
            clicks +
            " targets found. Say “do " +
            skill.name +
            "” to run it.";
    }
    return "Done · " + skill.name;
  }
  close() {
    this.stopRecording();
    if (this.review && !this.review.isDestroyed()) this.review.destroy();
  }
}
module.exports = { Teacher, frontApp, skillKey };
