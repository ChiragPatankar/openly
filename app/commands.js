const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { quickCommand } = require("./languages");
const { shortcut } = require("./shortcuts");
const folders = ["desktop", "downloads", "documents", "pictures", "videos"];
const programs = {
  calendar: ["Calendar", "outlookcal:"],
  mail: ["Mail", "mailto:"],
  calculator: ["Calculator", "calc.exe"],
  notes: ["Notes", "notepad.exe"],
  files: ["Finder", "explorer.exe"],
  browser: ["Safari", "https://www.google.com"],
  settings: ["System Settings", "ms-settings:"],
  music: ["Music", "spotify:"],
  camera: ["Photo Booth", "microsoft.windows.camera:"],
  spotify: ["Spotify", "spotify:"],
  chrome: ["Google Chrome", "chrome.exe"],
  slack: ["Slack", "slack:"],
  textedit: ["TextEdit", "notepad.exe"],
  notepad: ["TextEdit", "notepad.exe"],
};
const appNames = [...Object.keys(programs), ...folders];
// Names models often use for the same programs.
const aliases = {
  safari: "browser",
  "web browser": "browser",
  "default browser": "browser",
  "google chrome": "chrome",
  finder: "files",
  "file explorer": "files",
  "system settings": "settings",
  "system preferences": "settings",
  "photo booth": "camera",
  "apple music": "music",
  "text edit": "textedit",
  "note pad": "notepad",
  calc: "calculator",
};
// "Chrome", "Google Chrome.app" and "Safari" mean listed programs.
function appName(text) {
  const name = text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\.app$/, "");
  if (Object.hasOwn(aliases, name)) return aliases[name];
  // Whisper often adds a plural: "open calculators".
  const known = (n) =>
    Object.hasOwn(programs, n) ||
    folders.includes(n) ||
    Object.hasOwn(aliases, n);
  if (!known(name) && name.endsWith("s") && known(name.slice(0, -1)))
    return appName(name.slice(0, -1));
  return name;
}
// Mac apps installed in the usual folders, by a key without case, spaces or
// marks, so "open whatsapp" finds WhatsApp.app. Read again after a minute.
const appKey = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
let installed = { at: -Infinity, apps: new Map() };
function installedApp(name, now = Date.now()) {
  if (installed.fixed !== true && now - installed.at > 60000) {
    const apps = new Map();
    for (const dir of [
      "/Applications",
      "/Applications/Utilities",
      "/System/Applications",
      "/System/Applications/Utilities",
      path.join(os.homedir(), "Applications"),
    ])
      try {
        for (const file of fs.readdirSync(dir))
          if (file.endsWith(".app"))
            apps.set(appKey(file.slice(0, -4)), file.slice(0, -4));
      } catch {}
    installed = { at: now, apps };
  }
  return installed.apps.get(appKey(name));
}
// Tests pass a fixed list instead of reading this computer's folders.
function useInstalledApps(names) {
  installed = {
    fixed: true,
    apps: new Map(names.map((n) => [appKey(n), n])),
  };
}
// Marks a close request for an app outside the list, by the name the person
// said. Only the local matcher sets it, so a model can never quit such apps.
const byName = Symbol("byName");
const spokenApp = /^[\p{L}\p{N}][\p{L}\p{N}'&.]*(?: [\p{L}\p{N}'&.]+){0,2}$/u;
const notApps =
  /\b(?:it|that|this|these|them|tabs?|windows?|everything|all|door|screen|fullscreen|mode|menu|dialog|popup)\b/;
// Quitting the file manager only restarts it.
const closable = (text) => {
  const name = appName(text);
  return Object.hasOwn(programs, name) && name !== "files";
};
// Every desktop driver accepts these chords.
const chordPattern =
  "(?:(?:primary|ctrl|alt|shift|meta)\\s*\\+\\s*){0,4}(?:[a-z0-9,./=[\\]-]|space|enter|tab|escape|backspace|delete|home|end|left|right|up|down|pageup|pagedown)";
const chordOnly = new RegExp("^" + chordPattern + "$", "i");

function spoken(input) {
  return input
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^(?:hey,? )?openly,? /, "")
    .replace(/^(?:can you |could you )/, "")
    .replace(/^please,? /, "")
    .replace(/,? please$/, "");
}
function local(input, language, platform = process.platform) {
  const literal = /^(type|label) ([\s\S]+)$/i.exec(input.trim());
  if (literal)
    return {
      action: literal[1].toLowerCase(),
      text: literal[2],
      ...(/^label$/i.test(literal[1]) ? { x: 500, y: 400 } : {}),
    };
  const text = spoken(input);
  const open =
    /^open (?:(?:my|the) )?([a-z]+(?: [a-z]+)??)( folder)?(?: app)?$/.exec(
      text,
    );
  const name = open && appName(open[1]);
  if (
    open &&
    (folders.includes(name) || (!open[2] && Object.hasOwn(programs, name)))
  )
    return { action: "open", text: name };
  // Any other installed Mac app, by its own name. Anything else, such as a
  // website, still goes to the model.
  const wanted =
    platform === "darwin" &&
    /^open (?:(?:my|the) )?(.+?)(?: app)?$/u.exec(text)?.[1];
  const found =
    wanted && spokenApp.test(wanted) && !notApps.test(wanted)
      ? installedApp(wanted)
      : null;
  if (found) return { action: "open", text: found, [byName]: true };
  const close =
    /^(?:close|quit|exit) (?:(?:my|the) )?([a-z]+(?: [a-z]+)??)(?: app)?$/.exec(
      text,
    );
  if (close && closable(close[1]))
    return { action: "close", text: appName(close[1]) };
  const other = /^(?:close|quit|exit) (?:(?:my|the) )?(.+?)(?: app)?$/u.exec(
    text,
  )?.[1];
  if (
    other &&
    spokenApp.test(other) &&
    !notApps.test(other) &&
    !Object.hasOwn(programs, appName(other))
  )
    return { action: "close", text: other, [byName]: true };
  const step = shortcut(text, platform);
  if (step) return step;
  // Keep punctuation keys (press primary+.) intact.
  const key = new RegExp("^press (" + chordPattern + ")$", "i");
  const chord = key.exec(input.trim()) || key.exec(text);
  if (chord) return { action: "press", text: chord[1] };
  if (text === "click") return { action: "click" };
  const record = /^record (\d+)(?: seconds?)?$/.exec(text);
  if (record) return { action: "record", seconds: +record[1] };
  return quickCommand(input, language);
}

// A lone spoken word that is not a command ("Fun", "Place") is almost always
// a fragment of nearby talk, so it never reaches a model. Scripts written
// without spaces are left alone.
const fragment = (text) =>
  /^[\p{Script=Latin}\p{N}'’.,!?-]+$/u.test(text.trim());

// With the wake word on, only speech that starts with "Openly" counts. Speech
// recognition writes the name several ways ("Open Lee", "Openly,"). Returns
// the request without the name, or null when it wasn't addressed to Openly.
const wakeWord =
  /^\s*(?:(?:hey|hi|ok|okay)[\s,]+)?open[\s-]?(?:ly|lee|ley|li)\b[\s,.!:;-]*/iu;
function wake(text) {
  const match = typeof text === "string" && wakeWord.exec(text);
  if (!match) return null;
  return text.slice(match[0].length).trim() || null;
}
// People pause after a name ("Openly… close it"), and the pause ends the
// utterance. "Openly" alone opens a short window for the next request.
class WakeWord {
  constructor(now = () => performance.now(), window = 6000) {
    Object.assign(this, { now, window, until: 0 });
  }
  // The request to act on, "" after the name alone, or null to ignore.
  filter(text) {
    const request = wake(text);
    if (request) {
      this.until = 0;
      return request;
    }
    if (typeof text === "string" && wakeWord.test(text)) {
      this.until = this.now() + this.window;
      return "";
    }
    const armed = this.now() < this.until;
    this.until = 0;
    return armed && typeof text === "string" && text.trim() ? text : null;
  }
}

// Resolve a short follow-up only after a successful local scroll. Never infer
// clicks, target coordinates, or a direction from a model's previous actions.
class LocalCommands {
  constructor(now = () => performance.now()) {
    this.now = now;
  }
  reset() {
    this.previous = null;
  }
  match(input, language) {
    const previous = this.previous;
    this.reset();
    // "Close it" means the program Openly opened most recently, never
    // whatever happens to be in front.
    if (
      this.opened &&
      this.now() - this.opened.at < 600000 &&
      /^(?:close|quit|exit) (?:it|that|this)$/.test(spoken(input))
    )
      return {
        action: "close",
        text: this.opened.name,
        ...(this.opened.byName ? { [byName]: true } : {}),
      };
    if (
      previous &&
      this.now() - previous.at < 15000 &&
      /^(?:a little more|a bit more|scroll a little more)$/.test(spoken(input))
    )
      return { action: "scroll", dy: previous.direction * 200 };
    // "Again" repeats the last local scroll exactly, in the same direction.
    if (
      previous &&
      this.now() - previous.at < 15000 &&
      /^(?:again|once more|one more time|more|keep going|keep scrolling|scroll more|scroll again)$/.test(
        spoken(input),
      )
    )
      return { action: "scroll", dy: previous.dy };
    return local(input, language);
  }
  completed(step) {
    if (step.action === "open" && step[byName])
      this.opened = { at: this.now(), name: step.text, byName: true };
    else if (step.action === "open" && closable(step.text))
      this.opened = { at: this.now(), name: appName(step.text) };
    if (step.action === "close") this.opened = null;
    if (step.action === "scroll" && step.dy)
      this.previous = {
        at: this.now(),
        direction: Math.sign(step.dy),
        dy: step.dy,
      };
  }
}
const actions = [
  "open",
  "close",
  "move",
  "click",
  "double_click",
  "right_click",
  "scroll",
  "press",
  "type",
  "label",
  "box",
  "line",
  "copy_region",
  "record",
  "wait",
];
// Marks a step created by Openly itself (teaching and saved skills). A Symbol
// never survives JSON, so no model reply can carry it.
const internal = Symbol("internal");
const number = { type: "number", minimum: 0, maximum: 1000 };
const maxSteps = 8;
const tool = {
  type: "function",
  name: "desktop",
  description: `Perform 1–${maxSteps} ordered actions per call, including waits. All positions and dimensions use 0 to 1000 on each axis. Inspect the new screen before the next batch.`,
  parameters: {
    type: "object",
    required: ["steps"],
    properties: {
      steps: {
        type: "array",
        minItems: 1,
        maxItems: maxSteps,
        items: {
          type: "object",
          required: ["action"],
          properties: {
            action: { type: "string", enum: actions },
            x: number,
            y: number,
            w: number,
            h: number,
            text: {
              type: "string",
              description:
                "Literal typing, label, shortcut or app name: " +
                appNames.join(", "),
            },
            dy: {
              type: "integer",
              description: "Scroll amount. Positive down.",
            },
            seconds: {
              type: "number",
              description: "Recording length, 1–15 seconds",
            },
            control: {
              type: "integer",
              minimum: 1,
              maximum: 48,
              description:
                "Number of a listed control to click, instead of x and y",
            },
          },
        },
      },
    },
  },
};
function validate(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > maxSteps)
    throw Error(`Expected 1–${maxSteps} actions`);
  for (const s of steps) {
    if (s?.[internal] && steps.length === 1) continue;
    if (!s || !actions.includes(s.action)) throw Error("Unsupported action");
    const { action: a, x, y, w, h } = s;
    if (
      ["open", "close", "type", "press", "label"].includes(a) &&
      (typeof s.text !== "string" || !s.text || s.text.length > 5000)
    )
      throw Error("Invalid text");
    if (a === "open" && s[byName]) continue;
    if (a === "open") {
      const name = appName(s.text);
      if (!appNames.includes(name)) throw Error("Unsupported app");
      s.text = name;
    }
    if (a === "close") {
      if (s[byName] && spokenApp.test(s.text)) continue;
      if (!closable(s.text)) throw Error("Unsupported app");
      s.text = appName(s.text);
    }
    // A numbered control is resolved to a position by Openly before running.
    // Without x or y, an unresolved click would land under the pointer.
    if (
      s.control != null &&
      (!a.includes("click") ||
        !Number.isInteger(s.control) ||
        s.control < 1 ||
        s.control > 48 ||
        x != null ||
        y != null)
    )
      throw Error("Invalid control");
    if (a === "press" && !chordOnly.test(s.text.trim()))
      throw Error("Unsupported shortcut");
    if (a === "scroll" && (!Number.isInteger(s.dy) || Math.abs(s.dy) > 3000))
      throw Error("Invalid scroll amount");
    if (
      a === "record" &&
      (!Number.isInteger(s.seconds) || s.seconds < 1 || s.seconds > 15)
    )
      throw Error("Record 1–15 seconds");
    if (
      ["move", "label", "line", "box", "copy_region"].includes(a) ||
      x != null ||
      y != null
    ) {
      if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000))
        throw Error("Invalid position");
    }
    if (
      ["box", "line", "copy_region"].includes(a) &&
      (![w, h].every((n) => Number.isFinite(n) && n > 0) ||
        x + w > 1000 ||
        y + h > 1000)
    )
      throw Error("Invalid region");
  }
  return steps;
}
module.exports = {
  internal,
  useInstalledApps,
  fragment,
  wake,
  WakeWord,
  local,
  LocalCommands,
  programs,
  folders,
  validate,
  tool,
  maxSteps,
};
