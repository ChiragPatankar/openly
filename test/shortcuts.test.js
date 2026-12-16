const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  local,
  LocalCommands,
  validate,
  useInstalledApps,
} = require("../app/commands");
const { chord } = require("../app/linux");
const LocalVision = require("../app/local-vision");
const { Vercel } = require("../app/vercel");
const { endpoint } = require("../app/local-services");

test("allow only named folders and apps, including polite spoken requests", () => {
  for (const [input, name] of [
    ["Hey Openly, can you open Chrome?", "chrome"],
    ["Hey, openly, can you open Chrome?", "chrome"],
    ["Openly, please open my Downloads folder.", "downloads"],
    ["Open the desktop", "desktop"],
    ["Open my documents", "documents"],
    ["Could you open pictures, please?", "pictures"],
    ["open videos", "videos"],
  ]) {
    const step = local(input);
    assert.deepEqual(step, { action: "open", text: name });
    validate([step]);
  }
  for (const input of [
    "open ../Documents",
    "open the chrome folder",
    "open https://example.com",
    "don't open Chrome",
    "open constructor",
    "click and scroll down",
    "press enter then click",
    "scroll more",
    "scroll up if needed",
    "open downloads and erase them",
    "double click the second one",
    "open my work folder",
    "Hey, Open Sky, don't open Chrome",
    "scroll down, then go back up",
    "go to the next tab and close it",
    "switch to the previous tab if it is open",
  ])
    assert.equal(local(input), undefined, input);
  assert.throws(
    () => validate([{ action: "open", text: "/tmp" }]),
    /Unsupported app/,
  );
});

test("model shortcuts are checked before any step in the batch runs", () => {
  for (const text of ["f5", "shift", "alt+", "a+b", "ctrl+--help", "__proto__"])
    assert.throws(
      () =>
        validate([
          { action: "click", x: 10, y: 10 },
          { action: "type", text: "hello" },
          { action: "press", text },
        ]),
      /Unsupported shortcut/,
      text,
    );
  for (const text of ["primary+[", "Ctrl + Shift + T", "meta+]", "escape"]) {
    validate([{ action: "press", text }]);
    chord(text);
  }
});
test("navigation, selection and formatting send chords supported by each platform", () => {
  for (const [input, other, mac = other] of [
    ["open a new tab", "primary+t"],
    ["switch to tab 3", "primary+3"],
    ["next tab", "ctrl+tab"],
    ["go to the next tab", "ctrl+tab"],
    ["switch to the previous tab", "ctrl+shift+tab"],
    ["go to last tab", "primary+9"],
    ["previous tab", "ctrl+shift+tab"],
    ["reopen closed tab", "primary+shift+t"],
    ["select the address bar", "primary+l"],
    ["find on page", "primary+f"],
    ["go back", "alt+left", "primary+["],
    ["go forward", "alt+right", "primary+]"],
    ["switch apps", "alt+tab", "primary+tab"],
    ["zoom in", "primary+="],
    ["zoom out", "primary+-"],
    ["reset zoom", "primary+0"],
    ["page down", "pagedown"],
    ["scroll to the top", "ctrl+home", "primary+up"],
    ["select previous word", "ctrl+shift+left", "alt+shift+left"],
    ["select to the end of the line", "shift+end", "primary+shift+right"],
    ["underline the selection", "primary+u"],
    ["bold selected text", "primary+b"],
    ["press the right arrow key", "right"],
    ["press primary+.", "primary+."],
  ]) {
    for (const platform of ["linux", "win32", "darwin"]) {
      const step = local(input, "en", platform);
      assert.deepEqual(
        step,
        { action: "press", text: platform === "darwin" ? mac : other },
        input,
      );
      chord(step.text);
      validate([step]);
    }
  }
  assert.equal(local("tab 10"), undefined);
});
test("pointer actions use the current location and literals preserve punctuation", () => {
  assert.deepEqual(local("Double click."), { action: "double_click" });
  assert.deepEqual(local("Right-click"), { action: "right_click" });
  assert.deepEqual(local("Take a screenshot."), {
    action: "copy_region",
    x: 0,
    y: 0,
    w: 1000,
    h: 1000,
  });
  assert.equal(local("type Hello,   please?").text, "Hello,   please?");
  assert.equal(local("label Already\nDone!").text, "Already\nDone!");
  assert.throws(() => validate([local("scroll down 3001")]), /Invalid scroll/);
});
test("exact shortcuts accept whitespace after sentence-final punctuation", () => {
  const commands = new LocalCommands();
  for (const [input, language, expected] of [
    [" 向下滚动。   ", "zh-Hans", { action: "scroll", dy: 600 }],
    ["向下捲動。\u3000", "zh-Hant", { action: "scroll", dy: 600 }],
    ["Desplázate hacia abajo.\t", "es", { action: "scroll", dy: 600 }],
    ["Open calculator.   ", "en", { action: "open", text: "calculator" }],
  ])
    assert.deepEqual(commands.match(input, language), expected, language);
  for (const [input, language] of [
    ["不要向下滚动。   ", "zh-Hans"],
    ["向下捲動。接著停住。\u3000", "zh-Hant"],
    ["No te desplaces; desplázate hacia abajo. ", "es"],
    ["Desplázate hacia abajo. ", "zh-Hans"],
    ["Don't open calculator. ", "en"],
  ])
    assert.equal(commands.match(input, language), undefined, input);
});
test("a little more follows only a recent, completed local scroll", () => {
  let now = 10;
  const commands = new LocalCommands(() => now);
  const down = commands.match("Scroll down a bit.");
  assert.deepEqual(down, { action: "scroll", dy: 200 });
  assert.deepEqual(local("scroll down a little bit more"), down);
  assert.equal(commands.match("A little more."), undefined);
  commands.completed(down);
  now += 14999;
  assert.deepEqual(commands.match("A little more."), down);
  assert.equal(commands.match("A little more."), undefined);
  const up = commands.match("scroll up 400");
  commands.completed(up);
  assert.deepEqual(commands.match("Scroll a little more."), {
    action: "scroll",
    dy: -200,
  });
  for (const interrupt of [
    () => {
      now += 15000;
    },
    () => commands.match("which page is this?"),
    () => commands.match("click"),
    () => commands.reset(),
  ]) {
    commands.completed(up);
    interrupt();
    assert.equal(commands.match("A bit more."), undefined);
  }
});

for (const Client of [LocalVision, Vercel])
  test(
    Client.name +
      " routes Whisper shortcuts without requesting a screen or a model",
    async () => {
      const lines = ["Scroll down.", "A little more.", "Next tab."];
      const steps = [];
      const client = new Client(
        null,
        {
          arm() {},
          status() {},
          done() {},
          cancel() {},
          error: assert.fail,
          frame: assert.fail,
          act: async ([step], localOnly) => {
            assert.equal(localOnly, true);
            steps.push(step);
          },
        },
        async (url) => {
          assert.equal(url, endpoint("whisper") + "/inference");
          return Response.json({ text: lines.shift() });
        },
      );
      for (let turn = 0; turn < 3; turn++)
        await client.ask(null, "data:audio/wav;base64,YXVkaW8=");
      assert.deepEqual(steps, [
        { action: "scroll", dy: 600 },
        { action: "scroll", dy: 200 },
        { action: "press", text: "ctrl+tab" },
      ]);
    },
  );

for (const Client of [LocalVision, Vercel])
  test(
    Client.name + " ignores a lone spoken word that is not a command",
    async () => {
      const lines = ["Fun.", "Place", "Dot"];
      const done = [];
      const client = new Client(
        null,
        {
          arm() {},
          status() {},
          done: (text) => done.push(text),
          cancel() {},
          error: assert.fail,
          frame: assert.fail,
          act: assert.fail,
        },
        async () => Response.json({ text: lines.shift() }),
      );
      for (let turn = 0; turn < 3; turn++)
        await client.ask(null, "data:audio/wav;base64,YXVkaW8=");
      assert.deepEqual(done, ["Listening…", "Listening…", "Listening…"]);
    },
  );

test("open accepts listed programs in any case and common aliases", () => {
  for (const [text, name] of [
    ["Chrome", "chrome"],
    [" Google Chrome.app ", "chrome"],
    ["Safari", "browser"],
    ["Web Browser", "browser"],
    ["Finder", "files"],
    ["System Settings", "settings"],
    ["Downloads", "downloads"],
  ]) {
    const [step] = validate([{ action: "open", text }]);
    assert.equal(step.text, name, text);
  }
});

test("open still rejects web addresses and anything unlisted", () => {
  for (const text of [
    "YouTube",
    "youtube.com",
    "https://www.youtube.com/",
    "chrome.exe",
    "/tmp",
    "__proto__",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "ms-settings:",
    "Constructor",
  ])
    assert.throws(
      () => validate([{ action: "open", text }]),
      /Unsupported app/,
      text,
    );
});

test("close named programs, and 'close it' only after Openly opened one", () => {
  for (const [input, name] of [
    ["Close calculator.", "calculator"],
    ["close the calculator", "calculator"],
    ["Quit Google Chrome", "chrome"],
    ["Hey Openly, close Safari please", "browser"],
    ["exit the notes app", "notes"],
    ["Close text edit.", "textedit"],
  ])
    assert.deepEqual(local(input), { action: "close", text: name }, input);
  for (const input of ["close files", "close finder", "close tab", "close it"])
    assert.equal(local(input)?.action === "close", false, input);

  let now = 0;
  const commands = new LocalCommands(() => now);
  assert.equal(commands.match("close it")?.action === "close", false);
  commands.completed({ action: "open", text: "calculator" });
  assert.deepEqual(commands.match("Close it."), {
    action: "close",
    text: "calculator",
  });
  commands.completed({ action: "close", text: "calculator" });
  assert.equal(commands.match("close it")?.action === "close", false);
  commands.completed({ action: "open", text: "notes" });
  now = 11 * 60000;
  assert.equal(commands.match("close it")?.action === "close", false);

  assert.deepEqual(validate([{ action: "close", text: "Calculator" }]), [
    { action: "close", text: "calculator" },
  ]);
  assert.throws(() => validate([{ action: "close", text: "files" }]));
  assert.throws(() => validate([{ action: "close", text: "Terminal" }]));
});

test("open accepts spoken two-word names", () => {
  for (const [input, name] of [
    ["Open Google Chrome", "chrome"],
    ["open text edit", "textedit"],
    ["open the calculator app", "calculator"],
    ["open my downloads folder", "downloads"],
  ])
    assert.deepEqual(local(input), { action: "open", text: name }, input);
  assert.equal(local("open the pod bay doors"), undefined);
});

test("close any running app by the name said, but only from the local matcher", () => {
  const whatsapp = local("Close WhatsApp.");
  assert.equal(whatsapp.action, "close");
  assert.equal(whatsapp.text, "whatsapp");
  assert.deepEqual(validate([whatsapp]), [whatsapp]);
  assert.equal(local("quit the zoom app").text, "zoom");
  // The same request from a model is refused: it carries no local marker.
  assert.throws(
    () => validate(JSON.parse(JSON.stringify([whatsapp]))),
    /Unsupported app/,
  );
  for (const input of [
    "close it",
    "close all windows",
    "exit full screen",
    "close the door please",
    "close files",
  ])
    assert.notEqual(local(input)?.action, "close", input);
  assert.deepEqual(local("close this tab"), {
    action: "press",
    text: "primary+w",
  });
  assert.deepEqual(local("Open calculators"), {
    action: "open",
    text: "calculator",
  });
  assert.deepEqual(local("close calculators"), {
    action: "close",
    text: "calculator",
  });
});

test("open any installed Mac app by name; other words still go to the model", () => {
  useInstalledApps(["WhatsApp", "Visual Studio Code", "Calculator"]);
  const whatsapp = local("Open WhatsApp.", "en", "darwin");
  assert.equal(whatsapp.action, "open");
  assert.equal(whatsapp.text, "WhatsApp");
  assert.deepEqual(validate([whatsapp]), [whatsapp]);
  assert.equal(
    local("open visual studio code", "en", "darwin").text,
    "Visual Studio Code",
  );
  assert.deepEqual(local("open calculator", "en", "darwin"), {
    action: "open",
    text: "calculator",
  });
  for (const input of ["open youtube", "open worship"])
    assert.equal(local(input, "en", "darwin"), undefined, input);
  assert.deepEqual(local("open a new tab", "en", "darwin"), {
    action: "press",
    text: "primary+t",
  });
  assert.equal(local("open WhatsApp", "en", "win32"), undefined);
  // A model cannot open apps outside the list.
  assert.throws(
    () => validate([{ action: "open", text: "WhatsApp" }]),
    /Unsupported app/,
  );

  // "Close it" closes the app opened by name.
  const commands = new LocalCommands();
  commands.completed(whatsapp);
  const close = commands.match("close it");
  assert.equal(close.action, "close");
  assert.equal(close.text, "WhatsApp");
  assert.deepEqual(validate([close]), [close]);
});

test("again repeats only a recent local scroll, with its size and direction", () => {
  let now = 0;
  const commands = new LocalCommands(() => now);
  assert.equal(commands.match("Again."), undefined);
  const lot = commands.match("Scroll up a lot.");
  assert.deepEqual(lot, { action: "scroll", dy: -1800 });
  commands.completed(lot);
  now += 1000;
  assert.deepEqual(commands.match("Keep going."), lot);
  commands.completed(lot);
  assert.deepEqual(commands.match("again"), lot);
  assert.equal(commands.match("again"), undefined);
  commands.completed(lot);
  now += 15000;
  assert.equal(commands.match("Once more."), undefined);
});

test("reload and refresh press the page reload shortcut", () => {
  for (const text of ["Reload.", "refresh the page", "Reload this page"])
    assert.deepEqual(local(text), { action: "press", text: "primary+r" }, text);
});

test("the wake word strips Openly however speech recognition spells it", () => {
  const { wake } = require("../app/commands");
  for (const [said, request] of [
    ["Openly, scroll down.", "scroll down."],
    ["Hey Openly open Safari", "open Safari"],
    ["Open Lee, close it", "close it"],
    ["okay, openly: what does this error mean?", "what does this error mean?"],
    ["OPEN-LY next tab", "next tab"],
  ])
    assert.equal(wake(said), request, said);
  for (const said of [
    "scroll down",
    "Open Safari",
    "open library",
    "I said openly that",
    "Openly.",
    "",
    null,
  ])
    assert.equal(wake(said), null, String(said));
});

test("Openly alone opens a short window for the next request", () => {
  const { WakeWord } = require("../app/commands");
  let now = 0;
  const gate = new WakeWord(() => now);
  assert.equal(gate.filter("close text edit"), null);
  assert.equal(gate.filter("Openly."), "");
  now += 5000;
  assert.equal(gate.filter("Close text edit."), "Close text edit.");
  assert.equal(gate.filter("close text edit"), null);
  assert.equal(gate.filter("Hey Openly"), "");
  now += 6000;
  assert.equal(gate.filter("scroll down"), null);
  assert.equal(gate.filter("Openly, scroll down"), "scroll down");
});
