const {
  app,
  BrowserWindow,
  globalShortcut,
  dialog,
  Notification,
  ipcMain,
  screen,
  desktopCapturer,
  session,
  systemPreferences,
  safeStorage,
  clipboard,
  ClipboardItem,
  nativeImage,
  shell,
  Menu,
  Tray,
} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
// Install the Private mode guard before any client can open a connection.
const { PrivateMode, localProviders } = require("./private");
const privacy = new PrivateMode();
privacy.install({ http: require("node:http"), https: require("node:https") });
const privateMessage =
  "Private mode is on. Choose Ollama, MonstarX Studio or MiniCPM, or turn Private mode off in Preferences.";
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const {
  languageCatalog,
  languageCode,
  languageInstructions,
  whisperLanguage,
} = require("./languages");
const { LocalCommands, folders, programs, validate } = require("./commands");
const Live = require("./realtime");
const { Gemini } = require("./gemini");
const LocalVision = require("./local-vision");
const MiniCPM = require("./minicpm");
const { Vercel, CustomGateway, gatewayModels } = require("./vercel");
const {
  ready,
  discover,
  localSetup,
  endpoint,
  transcribe,
  spokenLanguages,
} = require("./local-services");
const { wave } = require("./speech");
// Load the local vision model before it's needed, so the first request
// doesn't pay for reading the weights (about 3 s for a 2B model).
let warmedAt = 0;
function warmModel() {
  if (Date.now() - warmedAt < 120000) return;
  warmedAt = Date.now();
  // Whisper's first transcription is slow too (~1.7 s instead of ~0.7 s).
  // Half a second of silence warms it up. Errors just mean it isn't running.
  if (["ollama", "studio", "vercel", "custom"].includes(provider()))
    transcribe(
      wave(Buffer.alloc(16000), 16000),
      fetch,
      AbortSignal.timeout(20000),
      "en",
    ).catch(() => {});
  if (provider() !== "ollama") return;
  fetch(endpoint("ollama") + "/api/generate", {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: modelSettings(config).ollama,
      keep_alive: "30m",
    }),
    signal: AbortSignal.timeout(60000),
  }).catch(() => {
    warmedAt = 0;
  });
}
const { Subscription, Server } = require("./codex");
const { OpenRouter, catalog } = require("./openrouter");
const {
  availableKey,
  modelSettings,
  credentials,
  readKey,
  saveConfig,
  codexModels,
  liveModels,
  defaults,
} = require("./providers");
const { Updates } = require("./updates");
const { permissions, requestMicrophone } = require("./permissions");
const { compact, BarBounds } = require("./bar-bounds");
const { Visibility, watchActiveWindow } = require("./visibility");
const { Guard, needsReview } = require("./controls/guard");
const { platformAccess } = require("./controls/platform");
const { pointTarget } = require("./controls/map");
const {
  approve,
  patchMatches,
  reviewing,
  reviewCount,
} = require("./controls/review");
const {
  pointerMode,
  movedDuringAction,
  watchMovement,
  alignWindowsPointer,
} = require("./input-guard");
const { language, translate } = require("./i18n");
const { Teacher, frontApp } = require("./teacher");
const {
  calculation,
  findKey,
  findClear,
  shown,
  splitOpen,
  inCalculator,
} = require("./calculator");
const { messageRequest, pickChat } = require("./messaging");
const { clickTarget, pickControl } = require("./quick");
let locale = "en";
const tr = (text, values) => translate(locale, text, values);
let visibility;
const provider = () => {
  const chosen = config.provider || availableKey(config) || "ollama";
  return privacy.enabled && !localProviders.includes(chosen)
    ? "ollama"
    : chosen;
};
let auth;
async function account(login) {
  auth?.close("Sign-in cancelled.");
  const client = (auth = new Server());
  try {
    const list = async () =>
      codexModels((await client.request("model/list")).data);
    if (await client.account()) return await list();
    if (!login) return [];
    const { authUrl, loginId } = await client.request("account/login/start", {
      type: "chatgpt",
    });
    const url = new URL(authUrl);
    if (url.origin !== "https://auth.openai.com")
      throw Error("Unexpected sign-in location.");
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Sign-in timed out. Try again.")),
        180000,
      );
      client.onError = (message) => {
        clearTimeout(timer);
        reject(Error(message));
      };
      client.onEvent = ({ method, params }) => {
        if (method !== "account/login/completed" || params.loginId !== loginId)
          return;
        clearTimeout(timer);
        if (params.success) resolve(true);
        else reject(Error("Sign-in was cancelled."));
      };
      shell.openExternal(authUrl).catch((e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
    return await list();
  } finally {
    client.close();
    if (auth === client) auth = null;
  }
}
ipcMain.handle("account", (_, login) => {
  if (privacy.enabled) throw Error(privateMessage);
  return account(login);
});
const shortcuts = new LocalCommands();
// Teaching phrases ("watch me", "done") and saved skill names take priority
// over built-in commands. The teacher is created once the app is ready.
let teacher;
{
  const builtIn = shortcuts.match.bind(shortcuts);
  shortcuts.match = (input, language) =>
    teacher?.match(input) || builtIn(input, language);
}
const linux = process.platform === "linux";
const driver = linux ? require("./linux").linux() : require("./native");
// Keep overlay bounds and input transparency under XWayland. Hyprland handles
// actual input and capture, including native Wayland clients.
if (driver.hypr) app.commandLine.appendSwitch("ozone-platform", "x11");
const mac = process.platform === "darwin";
let bar,
  overlay,
  tray,
  live,
  voice = false,
  busy = false,
  epoch = 0,
  previous,
  escapeTime = 0,
  escapeTimer,
  idleTimer,
  clearMarks,
  stopActiveWatch;
let config = {},
  configPath,
  shortcut;
const ui = (name, data) =>
  bar && !bar.isDestroyed() && bar.webContents.send("ui", name, data);
// OPENLY_DEBUG=1 writes every message the island shows to the log, which
// helps trace why a command did nothing. Off by default.
const debug = process.env.OPENLY_DEBUG === "1";
const status = (text) => {
  if (debug && text) console.log("[status] " + text);
  ui("status", text);
};
const primary = () => screen.getPrimaryDisplay();
const apiKey = () => readKey(provider(), config, safeStorage);
const guard = new Guard({
  access: platformAccess(),
  bounds: () => {
    if (
      driver.hypr ||
      (mac && !systemPreferences.isTrustedAccessibilityClient(false))
    )
      return null;
    const display = primary();
    if (mac) return display.bounds;
    if (linux && display.scaleFactor !== 1) return null;
    return linux
      ? display.bounds
      : screen.dipToScreenRect(null, display.bounds);
  },
  showLabel: mark,
  // Off by default: ordinary clicks run, risky ones still ask.
  everyClick: () => config.reviewClicks === true,
  read: () => media("frame"),
  approve: (proposal) => approve(proposal, tr, locale),
  patchMatches,
});
// Ollama and LM Studio run on this computer. MiniCPM takes no control list.
const sharesLocally = (mode) => mode === "ollama" || mode === "studio";
const permissionState = () =>
  permissions(process.platform, systemPreferences, driver.hypr);
const updates = new Updates({
  tr,
  app,
  dialog,
  shell,
  Notification,
  busy: () => busy || voice,
  beforeRestart: () => stop(),
  progress: (text) => {
    tray?.setToolTip(text || (voice ? listeningTip() : "Openly"));
    ui("updateProgress", text);
  },
});
function checkUpdates() {
  if (privacy.enabled) {
    show();
    status(tr("Update checks are off in Private mode."));
    return;
  }
  return updates.check();
}
ipcMain.handle("checkUpdates", checkUpdates);
ipcMain.handle("privacy", () => privacy.summary());
ipcMain.handle("privateMode", (_, enabled) => {
  const next = { ...config, privateMode: enabled === true };
  // Turning it on never leaves a cloud connection selected.
  if (next.privateMode && !localProviders.includes(provider()))
    next.provider = "ollama";
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
  privacy.set(next.privateMode);
  updates.schedule(!!next.automaticUpdates && !privacy.enabled);
  stop();
  return settings();
});
// Like update checks, pointer tolerance is available without a provider.
ipcMain.handle("pointerMode", (_, mode) => {
  if (mode !== pointerMode(mode)) throw Error("Unknown pointer tolerance.");
  const next = { ...config, pointerMode: mode };
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
});
// Takes effect on the next spoken request, with no reconnect.
ipcMain.handle("wakeWord", (_, enabled) => {
  const next = { ...config, wakeWord: enabled === true };
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
});
ipcMain.handle("reviewClicks", (_, enabled) => {
  const next = { ...config, reviewClicks: enabled === true };
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
});
ipcMain.handle("automaticUpdates", (_, enabled) => {
  const next = { ...config, automaticUpdates: enabled === true };
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
  updates.schedule(next.automaticUpdates && !privacy.enabled);
});
function settings() {
  return {
    version: app.getVersion(),
    packaged: app.isPackaged,
    automaticUpdates: !!config.automaticUpdates,
    wakeWord: !!config.wakeWord,
    reviewClicks: config.reviewClicks === true,
    provider: provider(),
    locale,
    fallbackProvider: availableKey(config) || "ollama",
    defaults,
    models: modelSettings(config),
    liveModels,
    credentials: credentials(config),
    customBaseUrl: config.customBaseUrl || "",
    language: languageCode(config.language),
    languages: languageCatalog(),
    preferences: config.preferences || "",
    slow: !!config.slow,
    shareControls: config.shareControls === true,
    pointerMode: pointerMode(config.pointerMode),
    speed: config.speed || "",
    shortcut,
    autoListen: !!config.autoListen,
    localVoice: !!config.localVoice,
    onboarded: !!config.onboarded,
    privateMode: privacy.enabled,
    privacy: privacy.summary(),
    localProviders,
    platform: process.platform,
    hypr: !!driver.hypr,
    permissions: permissionState(),
  };
}
ipcMain.handle("gatewayModels", async (_, id) => {
  const [models, speech] = await Promise.all([
    id === "vercel" ? gatewayModels().catch(() => []) : [],
    ready("whisper").then(
      () => true,
      () => false,
    ),
  ]);
  return { models, speech };
});
let routerList;
ipcMain.handle("routerModels", async () => {
  routerList = await catalog();
  return routerList;
});
const openMicrophone = () =>
  shell.openExternal(
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  );
ipcMain.handle("permissions", async (_, action) => {
  if (action === "input" && mac) {
    systemPreferences.isTrustedAccessibilityClient(true);
    if (!systemPreferences.isTrustedAccessibilityClient(false))
      shell.openExternal(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      );
  }
  if (action === "screen" && mac)
    shell.openExternal(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    );
  if (action === "mic" && mac)
    await requestMicrophone(systemPreferences, openMicrophone);
  if (action === "mic" && process.platform === "win32")
    shell.openExternal("ms-settings:privacy-microphone");
  if (action === "help" && linux)
    shell.openExternal(
      "https://github.com/ChiragPatankar/openly/blob/main/docs/linux.md",
    );
  return permissionState();
});
ipcMain.handle("testScreen", async () => {
  if (driver.hypr) {
    const output = await driver.monitor();
    if (!(await driver.screenshot(output.name)).length)
      throw Error("No screen image from grim.");
    return true;
  }
  return false;
});
const layout = new BarBounds();
let showingSettings = false;
function position(height) {
  bar.setBounds(
    layout.place(primary().workArea, null, height, showingSettings),
  );
}
function show() {
  warmModel();
  if (!bar || bar.isDestroyed()) return;
  if (visibility) visibility.parked = false;
  if (!bar.isFocused()) previous = driver.active?.();
  bar.show();
  bar.focus();
  ui("focus");
}
async function release() {
  if (!bar || bar.isDestroyed() || !bar.isFocused()) return;
  if (driver.hypr) {
    await driver.release();
    return;
  }
  if (linux) {
    bar.hide();
    bar.showInactive();
    return;
  }
  bar.blur();
  if (previous) driver.focus?.(previous);
}
function watchEscape() {
  if (!globalShortcut.isRegistered("Escape"))
    globalShortcut.register("Escape", () => {
      const now = Date.now();
      if (now - escapeTime < 1000) {
        stop();
        bar.hide();
      } else {
        stop();
        watchEscape();
        clearTimeout(escapeTimer);
        escapeTimer = setTimeout(() => {
          if (!busy && !voice) globalShortcut.unregister("Escape");
        }, 1050);
        status(tr("Paused · Esc again to close"));
      }
      escapeTime = now;
    });
}
function cancel() {
  guard.reset();
  disarm();
  epoch++;
  ui("cancel");
  if (overlay && !overlay.isDestroyed()) {
    overlay.hide();
    overlay.webContents.send("clear");
  }
}
function stop(message = "") {
  // Stop while teaching means "I'm done": open the review instead of losing it.
  if (teacher?.teaching) message = message || teacher.finish();
  shortcuts.reset();
  clearTimeout(idleTimer);
  clearTimeout(escapeTimer);
  cancel();
  live?.close();
  live = null;
  voice = busy = false;
  visibility?.restore();
  tray?.setToolTip("Openly");
  globalShortcut.unregister("Escape");
  ui("reset");
  status(message);
}
function listeningTip() {
  return liveModels[provider()] || provider() === "minicpm"
    ? tr("Openly · Sharing screen and microphone")
    : tr("Openly · Listening");
}
function finish(message) {
  if (guard.unverified)
    message = tr("No visible change. Check the result before continuing.");
  guard.reset();
  visibility?.restore();
  tray?.setToolTip(voice ? listeningTip() : "Openly");
  disarm();
  busy = false;
  status(message);
  ui("busy", false);
  if (!voice) {
    globalShortcut.unregister("Escape");
    ui("release");
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      live?.close();
      live = null;
    }, 90000);
  }
}
// Only monitor physical input while a model is deciding what to do.
const cursor = () =>
  driver.hypr ? driver.cursor() : screen.getCursorScreenPoint();
let monitor;
function disarm() {
  clearInterval(monitor);
  monitor = null;
}
function arm() {
  disarm();
  const moved = watchMovement(config.pointerMode);
  let reading = false;
  const id = (monitor = setInterval(
    async () => {
      if (reading) return;
      reading = true;
      let current;
      try {
        current = await cursor();
      } catch (e) {
        if (id === monitor) stop(e.message);
        return;
      } finally {
        reading = false;
      }
      if (id !== monitor) return;
      if (bar.isDestroyed()) return disarm();
      if (moved(current) || driver.typing() || bar.isFocused()) {
        live?.interrupt();
        finish(tr("Paused · You took control"));
      }
    },
    driver.hypr ? 140 : 45,
  ));
}
let requestId = 0;
const requests = new Map();
ipcMain.on("result", (_, id, value, error) => requests.get(id)?.(value, error));
async function media(kind, arg) {
  if (driver.hypr && kind !== "record") {
    const output = await driver.monitor();
    let img = nativeImage.createFromBuffer(
      await driver.screenshot(output.name),
    );
    if (img.isEmpty()) throw Error("No screen image from grim.");
    const { width, height } = img.getSize();
    if (kind === "crop") {
      const x = Math.floor((width * arg.x) / 1000),
        y = Math.floor((height * arg.y) / 1000);
      return img
        .crop({
          x,
          y,
          width: Math.max(1, Math.floor((width * arg.w) / 1000)),
          height: Math.max(1, Math.floor((height * arg.h) / 1000)),
        })
        .toDataURL();
    }
    if (Math.max(width, height) > 1440)
      img = img.resize(width >= height ? { width: 1440 } : { height: 1440 });
    return "data:image/jpeg;base64," + img.toJPEG(78).toString("base64");
  }
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    const timer = setTimeout(
      () => requests.get(id)?.(null, "Screen capture timed out."),
      25000,
    );
    requests.set(id, (value, error) => {
      clearTimeout(timer);
      requests.delete(id);
      if (error) reject(Error(error));
      else resolve(value);
    });
    ui("media", { id, kind, arg });
  });
}
function mark(s) {
  if (!overlay || overlay.isDestroyed()) return;
  if (!overlay.isVisible()) overlay.setBounds(primary().bounds);
  overlay.showInactive();
  overlay.webContents.send("mark", s);
  clearTimeout(clearMarks);
  clearMarks = setTimeout(() => {
    if (!overlay.isDestroyed()) {
      overlay.hide();
      overlay.webContents.send("clear");
    }
  }, 7000);
}
async function openProgram(name) {
  if (folders.includes(name)) {
    const error = await shell.openPath(app.getPath(name));
    if (error) throw Error("Could not open the " + name + " folder.");
    return;
  }
  if (linux) return driver.launch(name);
  // An installed Mac app outside the list, found by the local matcher.
  if (!Object.hasOwn(programs, name)) {
    if (!mac) throw Error("Unsupported app");
    await promisify(execFile)("/usr/bin/open", ["-a", name]).catch(() => {
      throw Error(tr("Could not open {app}.", { app: name }));
    });
    return;
  }
  const target = programs[name][mac ? 0 : 1];
  if (mac) await promisify(execFile)("/usr/bin/open", ["-a", target]);
  else if (target.endsWith(".exe"))
    await new Promise((resolve, reject) => {
      const child = require("node:child_process").spawn(target, [], {
        detached: true,
        stdio: "ignore",
      });
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    });
  else await shell.openExternal(target);
}
// Windows process names for programs that can be closed by name.
const windowsImages = {
  calculator: "CalculatorApp.exe",
  notes: "notepad.exe",
  notepad: "notepad.exe",
  textedit: "notepad.exe",
  chrome: "chrome.exe",
  spotify: "Spotify.exe",
  slack: "slack.exe",
};
const appKey = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
// Quitting these only restarts them or ends the session, or stops Openly.
const keepOpen = new Set([
  "finder",
  "dock",
  "loginwindow",
  "systemuiserver",
  "openly",
  "electron",
]);
// Finds a running Mac app by the name people see. Launch Services lists
// "Google Chrome" as Google_Chrome, and some apps hide marks in their names.
async function runningApp(name) {
  const run = promisify(execFile);
  const pidOf = async (id) =>
    Number(
      /"?pid"?\s*=\s*(\d+)/.exec(
        (await run("/usr/bin/lsappinfo", ["info", "-only", "pid", id])).stdout,
      )?.[1],
    );
  const { stdout } = await run("/usr/bin/lsappinfo", ["visibleProcessList"]);
  for (const [, id, raw] of stdout.matchAll(
    /(ASN:0x[0-9a-f]+-0x[0-9a-f]+)-"([^"]*)"/gi,
  )) {
    const label = raw
      .replace(/_/g, " ")
      .replace(/[\u200e\u200f]/g, "")
      .trim();
    if (appKey(label) !== appKey(name)) continue;
    const pid = await pidOf(id);
    if (pid) return { pid, label };
  }
  // Hidden apps are not in the visible list.
  const pid = await pidOf(name);
  return pid ? { pid, label: name } : null;
}
// Asks a program to quit the way its own Quit command does, so it can still
// ask about unsaved work. Returns a message when there was nothing to close.
async function closeProgram(name) {
  const listed = Object.hasOwn(programs, name);
  const label = listed
    ? programs[name][0]
    : name.replace(/^./, (c) => c.toUpperCase());
  if (mac) {
    const found = await runningApp(label);
    if (!found) return tr("{app} isn’t open", { app: label });
    const { pid } = found;
    if (keepOpen.has(appKey(found.label)) || pid === process.pid)
      throw Error(tr("Openly won’t quit {app}.", { app: found.label }));
    driver.quit(pid);
    for (let i = 0; i < 30; i++) {
      await delay(100);
      try {
        process.kill(pid, 0);
      } catch {
        return tr("Closed {app}", { app: found.label });
      }
    }
    return tr("{app} is still open. It may be asking to save.", {
      app: found.label,
    });
  }
  const image = windowsImages[name];
  if (process.platform !== "win32" || !image)
    throw Error(tr("Openly can’t close {app} here yet.", { app: label }));
  // Without /F, taskkill sends the same close request as the window's X.
  await promisify(execFile)("taskkill", ["/IM", image]).catch(() => {
    throw Error(tr("{app} isn’t open", { app: label }));
  });
  return tr("Closed {app}", { app: label });
}
let executing;
async function act(steps, localOnly = false) {
  if (teacher?.handles(steps)) {
    const result = await teacher.handle(steps[0]);
    // Keep Stop visible while teaching. It finishes the recording.
    if (teacher.teaching)
      setTimeout(() => teacher?.teaching && ui("busy", true));
    return result;
  }
  validate(steps);
  if (executing === epoch || reviewing())
    throw Error("Paused · Another action is pending.");
  const token = (executing = epoch);
  try {
    return await execute(steps, localOnly);
  } finally {
    if (executing === token) executing = undefined;
  }
}
async function execute(steps, localOnly) {
  disarm();
  if (!localOnly) shortcuts.reset();
  // Numbers refer to the control list sent with the image the model saw.
  // Resolve them all now: the first action replaces that list.
  if (steps.some((s) => s.control != null)) {
    if (localOnly) throw Error("Invalid control");
    steps = guard.resolve(steps);
  }
  const token = epoch;
  const bounds = driver.hypr ? await driver.monitor() : primary().bounds;
  const mode = pointerMode(config.pointerMode);
  let last = await cursor(),
    result = "";
  const check = async (reviewed = false) => {
    const current = await cursor();
    if (reviewed) last = current;
    if (token !== epoch) throw Error("Cancelled");
    if (
      movedDuringAction(mode, last, current) ||
      bar.isFocused() ||
      driver.typing()
    )
      throw Error("Paused · You took control");
    return current;
  };
  for (const [index, step] of steps.entries()) {
    let s = step;
    const a = s.action;
    if (token !== epoch) throw Error("Cancelled");
    const pointerInput = a.includes("click") || a === "scroll";
    let observed;
    if (!["label", "line", "box", "open", "close", "record"].includes(a))
      observed = await check();
    status(tr(a.replaceAll("_", " ") + "…"));
    // Approval may move the pointer. Preserve the original destination for
    // model clicks that omitted a position. Explicit built-in commands keep
    // their existing behavior, including the local scroll shortcut.
    if (!localOnly && a.includes("click") && s.x == null) {
      const x = ((last.x - bounds.x) * 1000) / bounds.width,
        y = ((last.y - bounds.y) * 1000) / bounds.height;
      if (!(x >= 0 && y >= 0 && x < 1000 && y < 1000))
        throw Error("Pointer outside the primary display.");
      s = { ...s, x, y };
    }
    // A scroll goes to whatever is under the pointer. Right after the mic is
    // clicked that is the island or the menu bar, and neither can scroll, so
    // scroll the middle of the screen instead.
    if (a === "scroll" && s.x == null) {
      const area = primary().workArea;
      const island = bar.isDestroyed() ? null : bar.getBounds();
      const onIsland =
        island &&
        bar.isVisible() &&
        last.x >= island.x &&
        last.x < island.x + island.width &&
        last.y >= island.y &&
        last.y < island.y + island.height;
      if (onIsland || last.y < area.y)
        s = {
          ...s,
          x: ((area.x + area.width / 2 - bounds.x) * 1000) / bounds.width,
          y: ((area.y + area.height / 2 - bounds.y) * 1000) / bounds.height,
        };
    }
    const before = localOnly ? {} : await guard.before(s, check);
    if (token !== epoch) throw Error("Cancelled");
    const verify = async () => {
      if (localOnly) return;
      if (token !== epoch) throw Error("Cancelled");
      const feedback = await guard.after(s, index < steps.length - 1);
      if (feedback) result = [result, feedback].filter(Boolean).join(" ");
    };
    if (before.pressed) {
      await delay(55);
      await verify();
      if (guard.unverified) break;
      continue;
    }
    if (["label", "box", "line"].includes(a)) {
      mark(s);
      continue;
    }
    if (a === "copy_region") {
      const data = await media("crop", s);
      await check();
      const prefix = "data:image/png;base64,";
      if (!data.startsWith(prefix)) throw Error("Expected a PNG screenshot");
      const image = new Blob(
        [Buffer.from(data.slice(prefix.length), "base64")],
        {
          type: "image/png",
        },
      );
      await clipboard.write([new ClipboardItem({ "image/png": image })]);
      result = localOnly ? tr("Screenshot copied") : "Screenshot copied";
      continue;
    }
    if (a === "record") {
      const data = await media("record", s.seconds);
      if (token !== epoch) return;
      const file = path.join(
        app.getPath("videos"),
        "Openly-" + Date.now() + ".webm",
      );
      await fs.promises.writeFile(file, Buffer.from(data));
      result = localOnly
        ? tr("Saved {file}", { file })
        : "Saved " + path.basename(file);
      continue;
    }
    if (a === "open") {
      await openProgram(s.text);
      if (!localOnly) await delay(220);
      await verify();
      if (guard.unverified) break;
      continue;
    }
    if (a === "close") {
      result = await closeProgram(s.text);
      await verify();
      if (guard.unverified) break;
      continue;
    }
    if (a === "wait") {
      await delay(400);
      continue;
    }
    if (mac && !systemPreferences.isTrustedAccessibilityClient(false))
      throw Error("Allow Accessibility in Settings to control apps.");
    if (s.x != null && (a === "move" || pointerInput)) {
      const p = {
        x:
          bounds.x +
          Math.min(bounds.width - 1, Math.round((s.x * bounds.width) / 1000)),
        y:
          bounds.y +
          Math.min(bounds.height - 1, Math.round((s.y * bounds.height) / 1000)),
      };
      const start = last;
      const frames = config.slow ? 16 : 1;
      for (let i = 1; i <= frames; i++) {
        await check();
        last = {
          x: Math.round(start.x + ((p.x - start.x) * i) / frames),
          y: Math.round(start.y + ((p.y - start.y) * i) / frames),
        };
        await driver.move(
          mac || driver.hypr ? last : screen.dipToScreenPoint(last),
        );
        if (frames > 1) await delay(12);
      }
      // Let the system report the new position before checking for takeover.
      if (pointerInput) await delay(15);
      if (
        a.includes("click") ||
        (a === "scroll" && process.platform === "win32")
      )
        observed = await check();
    }
    if (pointerInput) {
      if (visibility.park(last)) {
        await delay(35);
        observed = await check();
      }
      if (process.platform === "win32")
        alignWindowsPointer(last, observed, screen, driver.move, mode);
    }
    if (a.includes("click")) {
      if (!localOnly) {
        await guard.recheck(before, s);
        const current = await check();
        if (process.platform === "win32")
          alignWindowsPointer(last, current, screen, driver.move, mode);
      }
      await driver.click(
        last,
        a === "right_click" ? "right" : "left",
        a === "double_click" ? 2 : 1,
      );
    }
    if (a === "scroll") {
      await check();
      await driver.scroll(s.dy);
    }
    if (a === "press") {
      // Otherwise our global stop shortcut intercepts Escape before it
      // reaches the active app (e.g. leaving a text box in Excalidraw).
      const sendEscape =
        s.text.trim().toLowerCase() === "escape" &&
        globalShortcut.isRegistered("Escape");
      if (sendEscape) globalShortcut.unregister("Escape");
      try {
        await driver.press(s.text);
      } finally {
        if (sendEscape && token === epoch && (busy || voice)) watchEscape();
      }
    }
    if (a === "type") {
      for (const chunk of linux ? [s.text] : s.text.match(/.{1,60}/gsu)) {
        await check();
        await driver.type(chunk);
        await delay(12);
      }
    }
    if (!localOnly) await delay(config.slow ? 250 : 55);
    await verify();
    if (guard.unverified) break;
  }
  return result;
}
// "click Save": find the one control with that name in the active window and
// click it, without a screenshot or a model. Returns its name, or "" to let
// the model handle the request.
async function quickClick(text) {
  const name = clickTarget(text);
  if (!name) return "";
  const item = pickControl(await guard.map(), name);
  if (!item) return "";
  mark({ action: "label", text: item.name, x: item.x, y: item.y });
  await act([{ action: "click", x: item.x, y: item.y }], true);
  return item.name;
}
// Waits until an app Openly just opened is in front, so the next step and
// the model's next image see it. Gives up quietly after a few seconds.
async function untilFront(step) {
  if (!mac) return delay(900);
  const key = (n) =>
    String(n ?? "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "");
  const wanted = key(programs[step.text]?.[0] ?? step.text);
  for (let i = 0; i < 40; i++) {
    const front = key(await frontApp());
    if (front && (front.includes(wanted) || wanted.includes(front))) {
      await delay(350);
      return true;
    }
    await delay(100);
  }
  return false;
}
const calculatorFront = async () =>
  mac && /^calculator$/i.test((await frontApp()) ?? "");
// Presses Calculator's buttons by name: clear, the keys, then equals. Each
// press reads the window again, because a press uses up the read it came from.
async function calculate(keys, token) {
  for (let i = 0; i < 40; i++) {
    if (findKey(await guard.map(), "=")) break;
    if (token !== epoch) return "";
    await delay(100);
  }
  const press = async (find, label) => {
    if (token !== epoch) throw Error("Cancelled");
    const item = find(await guard.map());
    if (!item)
      throw Error(
        tr("Couldn’t find Calculator’s {key} button.", { key: label }),
      );
    const ok = await guard.access.run("press", item.target);
    if (!ok)
      throw Error(
        "Paused · Couldn’t confirm this button. No second click was sent.",
      );
    await delay(70);
    return item;
  };
  // "Clear" becomes "All Clear" once the entry is empty. End on All Clear.
  for (let i = 0; i < 2; i++) {
    const cleared = await press(findClear, "Clear");
    if (/^all clear$/i.test(cleared.name)) break;
  }
  for (const key of keys) await press((c) => findKey(c, key), key);
  return shown(keys);
}
// "Message Alex saying hello": open WhatsApp, search for the name, open the
// one chat whose name matches, type the message. Never presses Return.
async function messageChat({ name, text }, token) {
  const open = shortcuts.match("open WhatsApp", config.language);
  if (open?.action !== "open") throw Error(tr("WhatsApp isn’t installed."));
  const live = () => {
    if (token !== epoch) throw Error("Cancelled");
  };
  await act([open], true);
  shortcuts.completed(open);
  live();
  status(tr("Opening {app}…", { app: "WhatsApp" }));
  if (!(await untilFront(open))) throw Error(tr("WhatsApp didn’t open."));
  live();
  status(tr("Looking for {name}…", { name }));
  await act([{ action: "press", text: "primary+f" }], true);
  await delay(350);
  live();
  await act([{ action: "type", text: name }], true);
  let found = {};
  for (let i = 0; i < 15 && !found.item && !found.many; i++) {
    await delay(200);
    live();
    found = pickChat(await guard.map(), name);
  }
  const leave = () => act([{ action: "press", text: "escape" }], true);
  if (found.many) {
    await leave();
    return tr("Several chats match {name}: {list}. Say the full name.", {
      name,
      list: found.many.slice(0, 4).join(", "),
    });
  }
  if (!found.item) {
    await leave();
    return tr("No WhatsApp chat named {name}.", { name });
  }
  live();
  const ok = await guard.access.run("press", found.item.target);
  if (!ok) throw Error("Paused · Couldn’t open the chat. Nothing was typed.");
  await delay(600);
  live();
  if (!text) return tr("Opened {name}", { name: found.name });
  await act([{ action: "type", text }], true);
  return tr("Typed in {name} · press Return to send", { name: found.name });
}
// Requests that start by opening an app ("open WhatsApp and …") open it
// locally first. Calculator arithmetic never needs the model. Returns
// { result } when handled, { text } for the part left for the model, or null.
async function openFirst(text, token) {
  const doMath = async (keys) => {
    status(tr("Pressing {keys}", { keys: shown(keys) }));
    return { result: await calculate(keys, token) };
  };
  const message = messageRequest(text);
  if (message) return { result: await messageChat(message, token) };
  const inCalc = inCalculator(text);
  const pairs = inCalc ? [["open calculator", inCalc]] : splitOpen(text);
  for (const [first, rest] of pairs) {
    const step = shortcuts.match(first, config.language);
    if (step?.action !== "open") continue;
    // "Open WhatsApp and message Alex": the recipe opens WhatsApp itself.
    const chat = /whatsapp/i.test(step.text) && messageRequest(rest);
    if (chat) return { result: await messageChat(chat, token) };
    await act([step], true);
    shortcuts.completed(step);
    if (token !== epoch) return { result: "" };
    status(
      tr("Opening {app}…", { app: programs[step.text]?.[0] ?? step.text }),
    );
    await untilFront(step);
    if (token !== epoch) return { result: "" };
    const keys = calculation(rest);
    if (keys && step.text === "calculator") return doMath(keys);
    const next = shortcuts.match(rest, config.language);
    if (next) {
      const result = await act([next], true);
      shortcuts.completed(next);
      return { result };
    }
    return { text: rest };
  }
  const keys = calculation(text);
  if (keys && (await calculatorFront())) return doMath(keys);
  return null;
}
function configured() {
  return Boolean(config.provider || availableKey(config));
}
function connect() {
  if (!configured())
    throw Error(
      tr(
        "Choose a connection in Settings and save before sharing your screen.",
      ),
    );
  clearTimeout(idleTimer);
  if (live) return live;
  const mode = provider();
  if (privacy.enabled && !localProviders.includes(mode))
    throw Error(tr(privateMessage));
  const key = apiKey();
  if (mode === "vercel" && !key)
    throw Error(tr("Add your Vercel AI Gateway API key in Settings."));
  if (mode === "openrouter" && !key)
    throw Error(tr("Add your OpenRouter API key in Settings."));
  if (mode === "api" && !key)
    throw Error(
      tr("Add an OpenAI API key in Settings for voice and screen requests."),
    );
  const Client = {
    chatgpt: Subscription,
    api: Live,
    gemini: Gemini,
    routerlive: Gemini,
    ollama: LocalVision,
    studio: LocalVision,
    minicpm: MiniCPM,
    openrouter: OpenRouter,
    vercel: Vercel,
    custom: CustomGateway,
  }[mode];
  let settled;
  function prepare() {
    if (visibility.shield()) {
      tray.setToolTip(voice ? listeningTip() : tr("Openly · Working"));
      settled = delay(55);
    }
  }
  return (live = new Client(key, {
    prepare,
    provider: mode,
    model: modelSettings(config)[mode],
    ...(mode === "custom" ? { baseUrl: config.customBaseUrl } : {}),
    speed: config.speed,
    selected: (model) => ui("model", model),
    audioEnabled: !!config.routerAudio,
    localVoice: mode === "chatgpt" && !!config.localVoice,
    language: languageCode(config.language),
    preferences: [languageInstructions(config.language), config.preferences]
      .filter(Boolean)
      .join("\n"),
    cancel,
    shortcuts,
    // A local model keeps control names on this computer, so it always gets
    // them. Cloud connections only with the Settings switch on.
    observe: (frame, share = true) =>
      guard.observe(
        frame,
        share && (config.shareControls === true || sharesLocally(mode)),
      ),
    point: (text) => guard.point(text),
    wakeWord: () => config.wakeWord === true,
    quick: quickClick,
    openFirst: (text) => openFirst(text, epoch),
    act: (steps, localOnly) =>
      act(steps, !!localOnly && !steps.some((s) => needsReview(s))),
    done: finish,
    preview: () => visibility?.restore(),
    error: (message) => {
      stop(message);
      if (
        mode === "chatgpt" &&
        /Sign in with ChatGPT|available ChatGPT vision model|Codex CLI/.test(
          message,
        )
      )
        ui("reconnect");
    },
    status: (text) => {
      busy = true;
      ui("busy", true);
      watchEscape();
      status(text);
    },
    frame: async (background = false) => {
      const token = epoch;
      // Keep the sharing indicator and Stop button visible between commands.
      if (background !== true) prepare();
      await settled;
      if (token !== epoch || reviewing()) return "";
      const count = reviewCount();
      const frame =
        (background !== true && guard.takeFrame()) || (await media("frame"));
      return token === epoch && count === reviewCount() && !reviewing()
        ? frame
        : "";
    },
    arm,
  }));
}
ipcMain.handle("settings", settings);
ipcMain.handle("localModels", (_, id) => discover(id));
ipcMain.handle("localSetup", () => localSetup());
ipcMain.handle("localGuide", () =>
  shell.openExternal(
    "https://github.com/ChiragPatankar/openly/blob/main/docs/local.md",
  ),
);
ipcMain.handle("getKey", (_, id) => {
  if (id === "vercel")
    return shell.openExternal(
      "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys&title=AI+Gateway+API+Keys",
    );
  if (id === "gemini")
    return shell.openExternal("https://aistudio.google.com/apikey");
  if (id === "routerlive" || id === "openrouter")
    return shell.openExternal("https://openrouter.ai/settings/keys");
  if (id === "api")
    return shell.openExternal("https://platform.openai.com/api-keys");
});
ipcMain.handle("save", (_, prefs) => {
  if (privacy.enabled && !localProviders.includes(prefs?.provider))
    throw Error(privateMessage);
  const next = saveConfig(config, prefs, safeStorage);
  if (prefs.provider === "openrouter") {
    const entry = routerList?.find((m) => m.id === prefs.model);
    next.routerAudio = entry?.audio ?? prefs.model === defaults.openrouter;
    if (!next.routerAudio) next.autoListen = false;
  }
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
  stop();
  return settings();
});
ipcMain.on("resize", (event, height, settings) => {
  if (
    !bar ||
    bar.isDestroyed() ||
    event.sender !== bar.webContents ||
    !Number.isFinite(height) ||
    typeof settings !== "boolean"
  )
    return;
  showingSettings = settings;
  const bounds = bar.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const next = layout.place(area, bounds, height, settings);
  if (Object.keys(next).some((key) => next[key] !== bounds[key]))
    bar.setBounds(next);
});
ipcMain.on("stop", () => stop());
ipcMain.on("hide", () => {
  stop();
  if (!bar.isDestroyed()) bar.hide();
});
ipcMain.on("audio", (_, bytes) => {
  if (voice && !reviewing()) live?.audio(bytes);
});
ipcMain.handle("voice", async (_, automatic = false) => {
  const requested = epoch;
  if (
    (["studio", "ollama", "vercel", "custom"].includes(provider()) ||
      (provider() === "chatgpt" && config.localVoice)) &&
    !whisperLanguage(config.language)
  )
    throw Error(
      "Whisper cannot transcribe this language. Use text or change your connection or language.",
    );
  if (provider() === "api" && !apiKey())
    throw Error("Add an OpenAI API key in Settings first.");
  if (mac)
    await requestMicrophone(
      systemPreferences,
      automatic ? null : openMicrophone,
    );
  if (requested !== epoch) return;
  let client;
  try {
    client = connect();
  } catch (e) {
    if (provider() === "chatgpt") ui("reconnect");
    throw e;
  }
  if (requested !== epoch) return;
  if (client.voiceReady) {
    watchEscape();
    ui("busy", true);
    status(
      provider() === "chatgpt" && !config.localVoice
        ? tr("Connecting to ChatGPT…")
        : liveModels[provider()]
          ? tr("Connecting to Gemini Live…")
          : provider() === "openrouter"
            ? tr("Preparing OpenRouter…")
            : provider() === "minicpm"
              ? tr("Loading MiniCPM Live…")
              : tr("Checking local Whisper…"),
    );
    await client.voiceReady();
  }
  if (requested !== epoch) return;
  await release();
  if (requested !== epoch) return;
  voice = true;
  ui("busy", false);
  tray.setToolTip(listeningTip());
  watchEscape();
  status(tr("Listening…"));
  return { capture: !driver.hypr, rate: client.rate || 24000 };
});
// Prepare the local CLI during typing. No microphone, frames or prompt are sent.
ipcMain.on("warm", () => {
  if (!configured() || provider() !== "chatgpt" || live || busy || voice)
    return;
  try {
    const candidate = connect();
    const report = candidate.error;
    candidate.error = (message) => {
      if (busy || voice) report(message);
      else if (live === candidate) {
        live = null;
        if (
          /Sign in with ChatGPT|available ChatGPT vision model|Codex CLI/.test(
            message,
          )
        )
          ui("reconnect");
      }
    };
    idleTimer = setTimeout(() => {
      if (live === candidate) {
        candidate.close();
        live = null;
      }
    }, 90000);
  } catch (e) {
    if (/Codex CLI/.test(e.message)) ui("reconnect");
  }
});
ipcMain.on("command", async (_, input) => {
  if (!input.trim()) return;
  const step = shortcuts.match(input, config.language);
  // Opening an app and Calculator arithmetic work without a connection.
  const offline =
    splitOpen(input).length ||
    inCalculator(input) ||
    calculation(input) ||
    messageRequest(input);
  if (!step && !configured() && !pointTarget(input) && !offline) {
    ui("setup", input);
    return;
  }
  if (live) live.interrupt();
  else cancel();
  watchEscape();
  clearTimeout(idleTimer);
  const token = epoch;
  busy = true;
  ui("busy", true);
  try {
    await release();
    if (token !== epoch) return;

    if (step) {
      if (!["label", "open", "close", "record"].includes(step.action))
        await delay(35);
      if (token !== epoch) return;
      const result = await act([step], true);
      if (token === epoch) {
        shortcuts.completed(step);
        finish(result || tr("Done"));
      }
    } else {
      if (pointTarget(input)) {
        arm();
        status(tr("Looking…"));
      }
      if (await guard.point(input)) {
        if (token === epoch) finish(tr("Marked"));
        return;
      }
      if (token !== epoch) return;
      const prepared = await openFirst(input, token);
      if (token !== epoch) return;
      if (prepared?.result != null) {
        finish(prepared.result || tr("Done"));
        return;
      }
      if (prepared?.text) input = prepared.text;
      const clicked = prepared ? "" : await quickClick(input);
      if (clicked) {
        if (token === epoch) finish(tr("Clicked {name}", { name: clicked }));
        return;
      }
      if (token !== epoch) return;
      if (!configured()) {
        finish(tr("Couldn’t match a control in the active window."));
        ui("setup", input);
        return;
      }
      const client = connect();
      await client.ask(input).catch((e) => client.fail(e.message));
    }
  } catch (e) {
    if (token === epoch) stop(e.message);
  }
});
function windowFor(file, options) {
  const win = new BrowserWindow({
    frame: false,
    transparent: true,
    resizable: false,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
    ...options,
  });
  win.setAlwaysOnTop(true, "floating");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, file + ".html"));
  return win;
}
function cleanup() {
  teacher?.close();
  guard.reset();
  epoch++;
  disarm();
  stopActiveWatch?.();
  stopActiveWatch = null;
  clearTimeout(idleTimer);
  clearTimeout(escapeTimer);
  clearTimeout(clearMarks);
  updates.schedule(false);
  live?.close();
  live = null;
  auth?.close();
  auth = null;
}
if (!app.requestSingleInstanceLock() || process.argv.includes("--stop"))
  app.quit();
else
  app.whenReady().then(() => {
    locale = language(app.getPreferredSystemLanguages()[0] || app.getLocale());
    spokenLanguages([...app.getPreferredSystemLanguages(), app.getLocale()]);
    configPath = path.join(app.getPath("userData"), "preferences.json");
    // Openly was built from Opensky. Bring over settings and skills from a
    // copy that ran under the old name, once, and never overwrite.
    const legacy = path.join(app.getPath("appData"), "Open" + "sky");
    if (
      !fs.existsSync(configPath) &&
      fs.existsSync(path.join(legacy, "preferences.json"))
    ) {
      try {
        fs.mkdirSync(app.getPath("userData"), { recursive: true });
        fs.copyFileSync(path.join(legacy, "preferences.json"), configPath);
        if (fs.existsSync(path.join(legacy, "skills")))
          fs.cpSync(
            path.join(legacy, "skills"),
            path.join(app.getPath("userData"), "skills"),
            { recursive: true, force: false },
          );
      } catch {
        console.warn("Could not bring over settings from Opensky.");
      }
    }
    if (fs.existsSync(configPath)) {
      try {
        const saved = JSON.parse(fs.readFileSync(configPath, "utf8"));
        if (saved && typeof saved === "object") config = saved;
      } catch {
        console.warn("Could not read preferences. Using defaults.");
      }
    }
    // On unless you turn it off.
    privacy.set(config.privateMode !== false);
    privacy.protect(session.defaultSession);
    privacy.onBlock((summary) => ui("privacy", summary));
    warmModel();
    session.defaultSession.setDisplayMediaRequestHandler(
      async (req, callback) => {
        if (req.frame !== bar.webContents.mainFrame) return callback({});
        try {
          const sources = await desktopCapturer.getSources({
            types: ["screen"],
            thumbnailSize: { width: 0, height: 0 },
          });
          const video =
            sources.find((s) => s.display_id === String(primary().id)) ||
            (sources.length === 1 ? sources[0] : null);
          callback(video ? { video } : {});
        } catch {
          callback({});
        }
      },
    );
    overlay = windowFor("overlay", { focusable: false, ...primary().bounds });
    overlay.setIgnoreMouseEvents(true);
    // Keep step labels out of screenshots, so they never confuse a model or
    // the picture matching used to replay skills.
    overlay.setContentProtection(true);
    bar = windowFor("bar", {
      ...compact,
      ...(mac ? { type: "panel" } : {}),
    });
    visibility = new Visibility(bar);
    teacher = new Teacher({
      dir: path.join(app.getPath("userData"), "skills"),
      driver,
      bar: () => bar,
      overlay: () => overlay,
      ownNames: [app.getName(), "Electron", "Openly"],
      media,
      map: () => guard.map(),
      act: (steps) => act(steps, true),
      mark,
      clearMarks: () => {
        clearTimeout(clearMarks);
        if (overlay && !overlay.isDestroyed()) {
          overlay.hide();
          overlay.webContents.send("clear");
        }
      },
      release,
      status,
      progress: (data) => ui("progress", data),
      epoch: () => epoch,
    });
    position(compact.height);
    if (process.platform === "win32")
      stopActiveWatch = watchActiveWindow(bar, () => {
        previous = driver.active();
      });
    const toggle = () => {
      if (bar.isFocused()) {
        stop();
        bar.hide();
      } else show();
    };
    shortcut = globalShortcut.register("Control+Space", toggle)
      ? "Ctrl + Space"
      : globalShortcut.register("Alt+Space", toggle)
        ? "Alt + Space"
        : tr("Tray only");
    tray = new Tray(
      nativeImage
        .createFromPath(path.join(__dirname, "../assets/tray.png"))
        .resize({ width: 18, height: 18 }),
    );
    tray.setToolTip("Openly");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: tr("Show Openly"), click: show },
        { label: tr("Stop"), click: () => stop() },
        { label: tr("Check for Updates…"), click: checkUpdates },
        { type: "separator" },
        { label: tr("Quit Openly"), click: () => app.quit() },
      ]),
    );
    tray.on("click", show);
    updates.schedule(config.automaticUpdates && !privacy.enabled);
    app.on("activate", show);
    app.on("second-instance", (_, argv) => {
      if (argv.includes("--stop")) {
        stop();
        if (!bar.isDestroyed()) bar.hide();
      } else show();
    });
    screen.on("display-metrics-changed", (_, display, changed = []) => {
      if (bar.isDestroyed()) return;
      // The work area alone changes when the Dock or menu bar appears; the
      // screen positions an action relies on stay the same.
      const moved = changed.some((m) =>
        ["bounds", "scaleFactor", "rotation"].includes(m),
      );
      if (moved && (busy || reviewing()))
        stop(tr("Display changed. Ask again."));
      position(bar.getBounds().height);
    });
    bar.once("ready-to-show", show);
    bar.on("closed", () => {
      cleanup();
      app.quit();
    });
  });
app.on("will-quit", () => {
  cleanup();
  globalShortcut.unregisterAll();
});
