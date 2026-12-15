// Teach it once: pure logic shared by the recorder, the skill store and replay.
// Nothing here touches Electron, the network or the input driver, so every
// rule can be tested directly.
const fs = require("node:fs");
const path = require("node:path");

const clickActions = ["click", "double_click", "right_click"];
const stepActions = [...clickActions, "type", "press", "wait", "focus_app"];
const maxSteps = 40;
const maxName = 60;

// --- Spoken and typed intents ------------------------------------------------

function words(input) {
  return String(input)
    .trim()
    .toLowerCase()
    .replace(/[“”"]/g, "")
    .replace(/[.!?]+$/, "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^(?:hey,? )?(?:openly,? )?/, "")
    .replace(/^(?:can you |could you |please,? )/, "")
    .replace(/,? please$/, "");
}
function skillKey(name) {
  return words(name)
    .replace(/^(?:the|my) /, "")
    .replace(/ (?:skill|task|routine)$/, "")
    .replace(/[^\p{L}\p{N} ]/gu, "")
    .trim();
}
const finishPhrases =
  /^(?:done|i'?m done|i am done|finish(?:ed)?|stop teaching|end teaching|that'?s it|stop watching|save (?:it|this|that))$/;
const cancelPhrases =
  /^(?:cancel teaching|forget (?:it|this|that)|never mind)$/;

// Returns what a command means for teaching, or null to let other handlers try.
// While teaching, only finish and cancel phrases act; everything else is held
// back so a spoken word cannot click or type while you demonstrate.
function intent(input, { teaching = false, skills = [] } = {}) {
  const text = words(input);
  if (!text) return null;
  if (teaching) {
    if (finishPhrases.test(text)) return { kind: "finish" };
    if (cancelPhrases.test(text)) return { kind: "cancel" };
    return { kind: "ignore" };
  }
  const start =
    /^(?:watch me|teach(?: you)?|start teaching|learn this|record (?:a )?(?:skill|task))(?: (?:do|how to|to)?\s*(.{1,60}))?$/.exec(
      text,
    );
  if (start && !/^(?:me|you)$/.test(start[1] || ""))
    return { kind: "start", name: start[1]?.trim() || "" };
  if (/^(?:teach me|teach you)$/.test(text)) return { kind: "start", name: "" };
  if (
    /^(?:list|show)(?: me)?(?: (?:my|all(?: my)?|the))? skills$|^what (?:skills|can you do)/.test(
      text,
    )
  )
    return { kind: "list" };
  const forget = /^(?:forget|delete) (?:the )?(?:skill )?(.+)$/.exec(text);
  if (forget) {
    const skill = find(skills, forget[1]);
    if (skill) return { kind: "forget", skill };
  }
  // "show me weekly report": a dry run that points at each step's target
  // and never clicks or types.
  const preview =
    /^(?:show me(?: how (?:to|you))?|preview|dry run|rehearse)(?: (?:do|run))? (.+)$/.exec(
      text,
    );
  if (preview) {
    const plain = find(skills, preview[1]);
    if (plain && !blanks(plain.name).length)
      return { kind: "preview", skill: plain, values: {} };
    const rest = said(input).replace(
      /^(?:show me(?: how (?:to|you))?|preview|dry run|rehearse)(?:\s+(?:do|run))?\s+/i,
      "",
    );
    const filled = fillIn(skills, "do " + rest);
    if (filled) return { kind: "preview", ...filled };
  }
  const run = /^(?:do|run|play|repeat|start) (.+)$/.exec(text);
  const skill = find(skills, run ? run[1] : text);
  if (skill && !blanks(skill.name).length)
    return { kind: "run", skill, values: {} };
  const filled = fillIn(skills, input);
  if (filled) return { kind: "run", ...filled };
  return null;
}
function find(skills, name) {
  const key = skillKey(name);
  if (!key) return null;
  return skills.find((s) => skillKey(s.name) === key) || null;
}

// --- Blanks: "send report to {person}" ----------------------------------------

const blankPattern = /\{([^{}]{1,30})\}/g;
const blankName = /^[\p{L}][\p{L}\p{N} _-]{0,29}$/u;
const norm = (blank) => blank.trim().toLowerCase().replace(/\s+/g, " ");
// The blanks in a text, in order, without repeats: "{person}" → ["person"].
function blanks(text) {
  return [
    ...new Set(
      [...String(text ?? "").matchAll(blankPattern)].map((m) => norm(m[1])),
    ),
  ];
}
// Put said values into a text. Unknown blanks stay as they are.
function fill(text, values = {}) {
  return String(text).replace(blankPattern, (whole, blank) =>
    Object.hasOwn(values, norm(blank)) ? values[norm(blank)] : whole,
  );
}
// A command as said, with its capitals kept (they matter when typing a
// name), minus the wake word, polite words and the final punctuation.
function said(input) {
  return String(input)
    .trim()
    .replace(/[“”"]/g, "")
    .replace(/[.!?]+$/, "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^(?:hey,? )?(?:openly,? )?/i, "")
    .replace(/^(?:can you |could you |please,? )/i, "")
    .replace(/,? please$/i, "");
}
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// "do send report to Alex" against skills named with blanks. A skill with
// blanks always needs "do" or "run" in front, so it can't swallow ordinary
// commands. Returns { skill, values } or null.
function fillIn(skills, input) {
  const text = said(input);
  if (!/^(?:do|run|play|repeat|start)\s/i.test(text)) return null;
  for (const skill of skills) {
    const names = blanks(skill.name);
    if (!names.length) continue;
    const order = [];
    const source = skill.name
      .trim()
      .split(/\s+/)
      .map((token) => {
        const blank = /^\{([^{}]{1,30})\}$/.exec(token);
        if (!blank) return escape(token);
        order.push(norm(blank[1]));
        return "(.+?)";
      })
      .join("\\s+");
    const match = new RegExp(
      "^(?:do|run|play|repeat|start)\\s+(?:the\\s+|my\\s+)?" +
        source +
        "(?:\\s+(?:skill|task|routine))?$",
      "iu",
    ).exec(text);
    if (!match) continue;
    const values = {};
    order.forEach((blank, i) => {
      values[blank] = match[i + 1].trim().replace(/[,;:]+$/, "");
    });
    if (Object.values(values).every(Boolean)) return { skill, values };
  }
  return null;
}

// --- Click detection from polled button state --------------------------------

// Feed one sample per poll: { x, y, left, right, at }. Returns a recorded
// event when a click completes. A press that travels too far is a drag, which
// replay can't reproduce reliably, so it's reported and skipped.
class ClickDetector {
  constructor({ doubleMs = 450, slop = 8 } = {}) {
    Object.assign(this, { doubleMs, slop });
    this.down = null;
    this.last = null;
  }
  feed({ x, y, left, right, at }) {
    const pressed = left ? "left" : right ? "right" : null;
    if (!this.down && pressed) {
      this.down = { x, y, button: pressed, at };
      return { type: "press", x, y, button: pressed };
    }
    if (this.down && !pressed) {
      const down = this.down;
      this.down = null;
      if (Math.hypot(x - down.x, y - down.y) > this.slop) {
        this.last = null;
        return { type: "drag", x: down.x, y: down.y };
      }
      const last = this.last;
      if (
        down.button === "left" &&
        last &&
        last.button === "left" &&
        at - last.at <= this.doubleMs &&
        Math.hypot(down.x - last.x, down.y - last.y) <= this.slop
      ) {
        this.last = null;
        return { type: "double", x: down.x, y: down.y };
      }
      this.last = { ...down, at };
      return {
        type: "click",
        x: down.x,
        y: down.y,
        button: down.button,
      };
    }
    return null;
  }
}

// --- Finding a recorded target on the current screen -------------------------

// Color copy (3 bytes per pixel) of a 4-byte-per-pixel bitmap, sampled every
// `step` pixels and averaged over a `window`-wide square. A window twice the
// step makes the coarse pass blind to how fine detail (text, stripes) lines
// up with the grid. Comparing color matters: a yellow and a green button can
// share the same brightness. Channel order doesn't matter as long as both
// images use the same one.
function shrink({ data, width, height }, step = 1, window = step) {
  const w = Math.max(1, Math.floor(width / step)),
    h = Math.max(1, Math.floor(height / step));
  const out = new Uint8Array(w * h * 3);
  const pad = Math.floor((window - step) / 2);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y * step - pad),
      y1 = Math.min(height, y * step - pad + window);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x * step - pad),
        x1 = Math.min(width, x * step - pad + window);
      let a = 0,
        b = 0,
        c = 0;
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * width + x0) * 4;
        for (let xx = x0; xx < x1; xx++, i += 4) {
          a += data[i];
          b += data[i + 1];
          c += data[i + 2];
        }
      }
      const area = (y1 - y0) * (x1 - x0),
        o = (y * w + x) * 3;
      out[o] = a / area;
      out[o + 1] = b / area;
      out[o + 2] = c / area;
    }
  }
  return { data: out, width: w, height: h };
}
// Mean absolute difference per channel (0–255) of `needle` placed at
// (left, top) in `hay`. Stops early once the sum passes `limit`.
function difference(hay, needle, left, top, limit = Infinity) {
  let sum = 0;
  const row = needle.width * 3;
  for (let y = 0; y < needle.height; y++) {
    const h = ((top + y) * hay.width + left) * 3,
      n = y * row;
    for (let x = 0; x < row; x++)
      sum += Math.abs(hay.data[h + x] - needle.data[n + x]);
    if (sum > limit) return Infinity;
  }
  return sum / needle.data.length;
}
// Locate `patch` (a small bitmap cut around the original click) anywhere in
// `screen`. Both are { data, width, height } in 4-byte pixels. Returns the
// patch center in screen pixels and a mean per-channel difference (0–255),
// or null. A coarse pass over the whole screen keeps the best few places,
// then each is refined at full resolution. Distance from `near` (the
// original top-left corner) only breaks near-ties.
function findPatch(screen, patch, { coarse = 4, near, candidates = 8 } = {}) {
  if (
    !screen?.width ||
    !patch?.width ||
    patch.width > screen.width ||
    patch.height > screen.height
  )
    return null;
  const small = shrink(screen, coarse, coarse * 2),
    needle = shrink(patch, coarse, coarse * 2);
  const cols = small.width - needle.width + 1,
    rows = small.height - needle.height + 1;
  const scores = new Float32Array(cols * rows);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++)
      scores[y * cols + x] = difference(small, needle, x, y);
  // Best few places, at least half a patch apart.
  const picks = [];
  const apart = Math.max(
    2,
    Math.floor(Math.min(needle.width, needle.height) / 2),
  );
  for (let k = 0; k < candidates; k++) {
    let best = -1;
    for (let i = 0; i < scores.length; i++)
      if (scores[i] < Infinity && (best < 0 || scores[i] < scores[best]))
        best = i;
    if (best < 0) break;
    const bx = best % cols,
      by = Math.floor(best / cols);
    picks.push({ x: bx * coarse, y: by * coarse });
    for (
      let y = Math.max(0, by - apart);
      y <= Math.min(rows - 1, by + apart);
      y++
    )
      for (
        let x = Math.max(0, bx - apart);
        x <= Math.min(cols - 1, bx + apart);
        x++
      )
        scores[y * cols + x] = Infinity;
  }
  if (!picks.length) return null;
  const full = shrink(screen),
    fine = shrink(patch);
  let result = null;
  for (const pick of picks) {
    for (let y = pick.y - coarse; y <= pick.y + coarse; y++)
      for (let x = pick.x - coarse; x <= pick.x + coarse; x++) {
        if (
          x < 0 ||
          y < 0 ||
          x + fine.width > full.width ||
          y + fine.height > full.height
        )
          continue;
        const score = difference(
          full,
          fine,
          x,
          y,
          result ? (result.score + 1) * fine.data.length : Infinity,
        );
        if (score === Infinity) continue;
        const distance = near ? Math.hypot(x - near.x, y - near.y) : 0;
        // A clearly better picture wins; within 1 point, the closer one does.
        if (
          !result ||
          score < result.score - 1 ||
          (score <= result.score + 1 && distance < result.distance)
        )
          result = { score, distance, x, y };
      }
  }
  if (!result) return null;
  return {
    x: result.x + fine.width / 2,
    y: result.y + fine.height / 2,
    score: result.score,
  };
}
// Mean difference per channel below which a patch counts as the same target.
// JPEG noise and antialiasing usually stay under 6. A different button, even
// one with the same brightness, lands well above 20.
const matchLimit = 14;

// --- Waiting for the screen to settle -----------------------------------------

// True when two small bitmaps (4 bytes per pixel, same size) show the same
// screen: almost every pixel within `tolerance`, allowing a blinking caret or
// a ticking clock to change a tiny share of them.
function similar(a, b, { tolerance = 24, share = 0.004 } = {}) {
  if (!a || !b || a.length !== b.length || !a.length) return false;
  const limit = Math.ceil((a.length / 4) * share);
  let changed = 0;
  for (let i = 0; i < a.length; i += 4)
    if (
      Math.abs(a[i] - b[i]) +
        Math.abs(a[i + 1] - b[i + 1]) +
        Math.abs(a[i + 2] - b[i + 2]) >
        tolerance &&
      ++changed > limit
    )
      return false;
  return true;
}

// --- Skill files ---------------------------------------------------------------

const dataUrl = /^data:image\/png;base64,[A-Za-z0-9+/=]{1,400000}$/;
function cleanText(value, max) {
  return typeof value === "string" &&
    value.length <= max &&
    !/[\p{Cc}]/u.test(value.replace(/[\n\t]/g, ""))
    ? value
    : null;
}
function validateStep(step) {
  if (!step || !stepActions.includes(step.action))
    throw Error("Unsupported skill step.");
  const s = { action: step.action };
  if (clickActions.includes(step.action)) {
    if (
      ![step.x, step.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000)
    )
      throw Error("Invalid click position in skill.");
    s.x = Math.round(step.x);
    s.y = Math.round(step.y);
    if (step.app != null) {
      s.app = cleanText(step.app, 80);
      if (!s.app) throw Error("Invalid app name in skill.");
    }
    if (step.control) {
      const name = cleanText(step.control.name, 96),
        role = cleanText(step.control.role, 24);
      if (!name || !role) throw Error("Invalid control in skill.");
      s.control = { name, role };
    }
    if (step.patch) {
      const { data, width, height } = step.patch;
      if (
        typeof data !== "string" ||
        !dataUrl.test(data) ||
        ![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 4000)
      )
        throw Error("Invalid picture in skill.");
      s.patch = { data, width, height };
    }
    return s;
  }
  if (step.action === "type") {
    s.text = cleanText(step.text, 5000);
    if (!s.text) throw Error("A typing step needs text.");
    return s;
  }
  if (step.action === "press") {
    s.text = cleanText(step.text, 60);
    if (!s.text) throw Error("A key step needs keys.");
    return s;
  }
  if (step.action === "wait") {
    const seconds = Number(step.seconds);
    if (!(seconds > 0 && seconds <= 30)) throw Error("Wait 1–30 seconds.");
    s.seconds = Math.round(seconds * 10) / 10;
    return s;
  }
  s.app = cleanText(step.app, 80);
  if (!s.app || /[/\\]/.test(s.app)) throw Error("Invalid app name in skill.");
  return s;
}
function validateSkill(skill) {
  const name = cleanText(skill?.name, maxName)?.trim().replace(/\s+/g, " ");
  if (!name || !skillKey(name)) throw Error("Give the skill a name.");
  if (/^(?:done|cancel|stop|watch me|teach)/i.test(name))
    throw Error("That name is reserved. Pick another one.");
  if (!Array.isArray(skill.steps) || !skill.steps.length)
    throw Error("A skill needs at least one step.");
  if (skill.steps.length > maxSteps)
    throw Error("A skill can have up to " + maxSteps + " steps.");
  // Blanks: whole words in the name, simple names, at most five, and every
  // blank a step uses must be in the name, so you can always say its value.
  const named = blanks(name);
  if (named.length > 5) throw Error("A skill can have up to 5 blanks.");
  for (const token of name.split(" "))
    if (/[{}]/.test(token) && !/^\{[^{}]{1,30}\}$/.test(token))
      throw Error(
        "Put each blank in the name on its own, like “send report to {person}”.",
      );
  for (const blank of named)
    if (!blankName.test(blank))
      throw Error("Name blanks with plain words, like {person} or {day}.");
  if (named.length && !name.split(" ").some((t) => !/^\{.*\}$/.test(t)))
    throw Error("A skill name needs at least one word besides its blanks.");
  const steps = skill.steps.map(validateStep);
  steps.forEach((step, i) => {
    if (step.action === "press" && blanks(step.text).length)
      throw Error(
        "Blanks work in typing steps, not in keys (step " + (i + 1) + ").",
      );
    for (const blank of step.action === "type" ? blanks(step.text) : [])
      if (!named.includes(blank))
        throw Error(
          "Add {" +
            blank +
            "} to the skill name so you can say it, or remove it from step " +
            (i + 1) +
            ".",
        );
  });
  return {
    version: 1,
    name,
    created: Number.isFinite(skill.created) ? skill.created : Date.now(),
    steps,
  };
}
function fileName(name) {
  const slug = skillKey(name).replace(/ /g, "-").slice(0, 60);
  return (slug || "skill") + ".json";
}
class SkillStore {
  constructor(dir) {
    this.dir = dir;
  }
  list() {
    let names = [];
    try {
      names = fs.readdirSync(this.dir).filter((f) => f.endsWith(".json"));
    } catch {
      return [];
    }
    const skills = [];
    for (const file of names) {
      try {
        skills.push(
          validateSkill(
            JSON.parse(fs.readFileSync(path.join(this.dir, file), "utf8")),
          ),
        );
      } catch {
        // A damaged or hand-edited file is skipped, never half-run.
      }
    }
    return skills.sort((a, b) => a.name.localeCompare(b.name));
  }
  save(skill) {
    const clean = validateSkill(skill);
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    for (const other of this.list())
      if (skillKey(other.name) === skillKey(clean.name))
        fs.rmSync(path.join(this.dir, fileName(other.name)), { force: true });
    fs.writeFileSync(
      path.join(this.dir, fileName(clean.name)),
      JSON.stringify(clean),
      { mode: 0o600 },
    );
    return clean;
  }
  remove(name) {
    fs.rmSync(path.join(this.dir, fileName(name)), { force: true });
  }
}

// Plain-language description of a step for the review panel and status line.
function describe(step) {
  const where = step.app ? " in " + step.app : "";
  const target = step.control
    ? "“" + step.control.name + "”"
    : Math.round(step.x / 10) + "%, " + Math.round(step.y / 10) + "%";
  switch (step.action) {
    case "click":
      return "Click " + target + where;
    case "double_click":
      return "Double-click " + target + where;
    case "right_click":
      return "Right-click " + target + where;
    case "type":
      return "Type “" + step.text + "”";
    case "press":
      return "Press " + step.text;
    case "wait":
      return "Wait " + step.seconds + " s";
    case "focus_app":
      return "Switch to " + step.app;
  }
  return step.action;
}

module.exports = {
  blanks,
  fill,
  similar,
  intent,
  skillKey,
  ClickDetector,
  findPatch,
  matchLimit,
  validateSkill,
  validateStep,
  SkillStore,
  describe,
  clickActions,
  maxSteps,
};
