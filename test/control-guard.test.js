const test = require("node:test");
const assert = require("node:assert/strict");
const { validate } = require("../app/commands");
const { Guard, needsReview } = require("../app/controls/guard");
const { controlMap, hints, hit, cleanName } = require("../app/controls/map");
const { Access } = require("../app/controls/platform");
const { saveConfig } = require("../app/providers");
const bounds = { x: 0, y: 0, width: 1200, height: 800 };
const click = { action: "click", x: 500, y: 500 };
const button = {
  id: "local-only-id",
  role: "button",
  name: "Search",
  x: 550,
  y: 380,
  width: 100,
  height: 40,
};
const view = (...controls) => ({ window: "private-window", controls });
const noop = async () => {};
function setup({
  snapshot = () => view(button),
  screen = [],
  allow = true,
  press = () => true,
  matches = () => true,
} = {}) {
  const events = [];
  const guard = new Guard({
    bounds: () => bounds,
    access: new Access(
      {
        snapshot,
        press: (arg) => {
          events.push("press");
          return press(arg);
        },
        matches: (arg) => {
          events.push("matches");
          return matches(arg);
        },
      },
      120,
    ),
    read: async () => screen.shift() ?? "before",
    patchMatches: (a, b) => a === b,
    approve: async (proposal) => {
      events.push("ask");
      return typeof allow === "function" ? allow(proposal) : allow;
    },
    showLabel: (s) => events.push(s),
    delay: noop,
  });
  return { guard, events };
}

test("only named, in-bounds controls are eligible and native identities stay private", () => {
  const list = controlMap(
    view(
      button,
      { ...button, role: "input" },
      { ...button, x: -2 },
      { ...button, height: Infinity },
      { ...button, name: "hello@example.net" },
    ),
    bounds,
  );
  assert.equal(list.length, 1);
  assert.equal(hit(list, 500, 500).target.control, button);
  assert.equal(hit([...list, ...list], 500, 500), null);
  assert.match(hints(list), /\[1,"button","Search",500,500\]/);
  assert.doesNotMatch(hints(list), /private-window|local-only-id|example/);
  for (const s of [
    "user@test.org",
    "secret",
    "sk-private",
    "Bearer abc",
    "otp code",
    "a\nDelete",
    "123 456 789",
    "https://example.org",
    "\u202Etxt",
    "x".repeat(97),
  ])
    assert.equal(cleanName(s), "");
  assert.equal(cleanName("  검색  "), "검색");
  // WhatsApp's labels carry direction marks; overrides still reject.
  assert.equal(cleanName("\u200EEdit"), "Edit");
  assert.equal(
    cleanName("Ads Gallery, \u200E13 unread messages"),
    "Ads Gallery, 13 unread messages",
  );
  assert.equal(cleanName("\u2068Alex\u2069"), "Alex");
  assert.equal(cleanName("\u202DtxT"), "");
});
test("sharing is explicit, and changing a custom destination revokes it", () => {
  const prefs = {
    provider: "custom",
    model: "vision",
    baseUrl: "https://one.example/v1",
    key: "",
    preferences: "",
  };
  const initial = saveConfig({}, prefs, {}, {});
  assert.equal(initial.shareControls, false);
  const consent = saveConfig(
    initial,
    { ...prefs, shareControls: true },
    {},
    {},
  );
  assert.equal(consent.shareControls, true);
  assert.equal(
    saveConfig(
      consent,
      { ...prefs, baseUrl: "https://two.example/v1", shareControls: true },
      {},
      {},
    ).shareControls,
    false,
  );
  assert.equal(
    saveConfig(
      consent,
      { ...prefs, provider: "chatgpt", model: "vision" },
      {},
      {},
    ).shareControls,
    false,
  );
});
test("local detection starts with no wait for the helper, labels are optional", async () => {
  let release;
  const { guard } = setup({
    snapshot: () => new Promise((resolve) => (release = resolve)),
  });
  assert.equal(await guard.observe("before"), "");
  release(view(button));
  const hint = guard.observe("before", true);
  release(view(button));
  assert.match(await hint, /Search/);
  const stale = guard.observe("before", true);
  guard.reset();
  release(view(button));
  assert.equal(await stale, "");
});
test("exact local pointing rechecks identity and never presses a button", async () => {
  const { guard, events } = setup();
  assert.equal(await guard.point("Point to the search button."), true);
  assert.deepEqual(events, [
    "matches",
    { action: "label", x: 500, y: 500, text: "search button" },
  ]);
  for (const args of [
    { snapshot: () => view(button, button) },
    { matches: () => false },
    { snapshot: () => null },
  ]) {
    const { guard, events } = setup(args);
    assert.equal(await guard.point("Highlight search"), false);
    assert(!events.includes("press"));
  }
});
test("centered navigation buttons require approval before native activation", async () => {
  const { guard, events } = setup({ screen: ["before", "after"] });
  await guard.observe("before");
  assert.deepEqual(await guard.before(click, noop), { pressed: true });
  assert.deepEqual(events, ["ask", "press"]);
  assert.match(await guard.after(click, false), /screen changed/);
  assert.equal(guard.takeFrame(), "after");
  assert.equal(guard.takeFrame(), null);
  for (const step of [
    click,
    { ...click, x: 509 },
    { ...click, action: "double_click" },
  ]) {
    const { guard, events } = setup({ allow: false });
    await guard.observe("before");
    await assert.rejects(guard.before(step, noop), /cancelled/);
    assert.deepEqual(events, ["ask"]);
  }
});
test("an approval applies once to the original target and cannot come from model text", async () => {
  const { guard, events } = setup({
    snapshot: () => view({ ...button, name: "Send" }),
    allow: false,
  });
  await guard.observe("before");
  await assert.rejects(
    guard.before({ ...click, confirmed: true, text: "approved" }, noop),
    /cancelled/,
  );
  assert.deepEqual(events, ["ask"]);
  for (const name of ["Send", "Buy now", "Delete", "Confirm", "Post", "전송"])
    assert(needsReview(click, { ...button, name, x: 500, y: 500 }));
  for (const step of [
    { action: "press", text: "enter" },
    { action: "press", text: "primary+shift+enter" },
    { action: "type", text: "text" },
    { action: "copy_region" },
    { action: "record" },
    click,
  ])
    assert(needsReview(step));
  assert(!needsReview({ action: "scroll", dy: 100 }));
});
test("with every-click review off, only risky clicks ask", async () => {
  const ordinary = { everyClick: false };
  for (const name of [
    "Search",
    "7",
    "Calculator",
    "Settings",
    "Next",
    "Battery",
    "AppleCare & Warranty",
    "Display",
  ])
    assert.equal(
      needsReview(click, { ...button, name }, ordinary),
      false,
      name,
    );
  for (const name of [
    "Send",
    "Buy now",
    "Delete",
    "Sign out",
    "Allow",
    "전송",
    "发送",
    // Purchase and upgrade offers, such as System Settings' AppleCare sheet.
    "Get Coverage",
    "Upgrade to Pro",
    "Start Free Trial",
    "Add to Cart",
    "Continue to payment",
    "Start subscription",
    "Renew",
    "I Agree",
    "升级",
    "구독",
  ])
    assert(needsReview(click, { ...button, name }, ordinary), name);
  // Typing and key presses still ask either way.
  assert(needsReview({ action: "type", text: "hi" }, null, ordinary));
  assert(needsReview({ action: "press", text: "enter" }, null, ordinary));

  const { guard, events } = setup({ allow: false });
  guard.everyClick = () => false;
  await guard.observe("before");
  const { x, y } = (await guard.map())[0];
  await guard.before({ action: "click", x, y }, noop);
  assert(!events.includes("ask"));
  assert(events.includes("press"));
});
test("if an approved target changes, or a native press fails, never retry with the pointer", async () => {
  for (const options of [
    { screen: ["changed"] },
    { press: () => false },
    {
      press: () => {
        throw Error("unavailable");
      },
    },
  ]) {
    const { guard, events } = setup({
      ...options,
      snapshot: () => view({ ...button, name: "Delete" }),
    });
    await guard.observe("before");
    await assert.rejects(guard.before(click, noop), /Paused/);
    assert.deepEqual(events, options.screen ? ["ask"] : ["ask", "press"]);
  }
});
test("a press the app answered late counts as sent, is checked on screen and never repeated", async () => {
  const { guard, events } = setup({ press: () => "sent" });
  await guard.observe("before");
  const result = await guard.before(click, noop);
  assert.deepEqual(result, { pressed: true, unconfirmed: true });
  assert.deepEqual(events, ["ask", "press"]);
  // The screen didn't change, so the same press is refused next time.
  assert.match(await guard.after(click, false), /No visible change/);
  await guard.observe("before");
  await assert.rejects(guard.before(click, noop), /no visible effect/);
  assert.equal(events.filter((e) => e === "press").length, 1);
});
test("a fresh patch is checked at the raw click even if the app lacks controls", async () => {
  const { guard, events } = setup({
    snapshot: () => null,
    screen: ["before", "moved"],
  });
  await guard.observe("before");
  const result = await guard.before(click, noop);
  await assert.rejects(guard.recheck(result, click), /changed/);
  assert.deepEqual(events, ["ask"]);
});
test("no progress stops a dependent batch and blocks even a slightly shifted repeat of a native press", async () => {
  const { guard, events } = setup();
  await guard.observe("before");
  await guard.before(click, noop);
  assert.match(
    await guard.after(click, true),
    /Remaining actions were skipped/,
  );
  assert(guard.unverified);
  await assert.rejects(
    guard.before({ action: "press", text: "enter" }, noop),
    /Waiting/,
  );
  await guard.observe("before");
  await assert.rejects(
    guard.before({ ...click, x: 501 }, noop),
    /no visible effect/,
  );
  assert.deepEqual(events, ["ask", "press"]);
  guard.reset();
  assert.equal(guard.unverified, false);
});
test("a late screen update is sampled once without sending more input", async () => {
  const { guard, events } = setup({
    screen: ["before", "before", "after", "after", "next"],
  });
  await guard.observe("before");
  await guard.before(click, noop);
  assert.match(await guard.after(click, false), /screen changed/);
  await guard.before(click, noop);
  assert.match(await guard.after(click, false), /screen changed/);
  assert.deepEqual(events, ["ask", "press", "ask", "press"]);
});
test("cancellation discards pending approval and verification", async () => {
  const { guard, events } = setup({
    snapshot: () => view({ ...button, name: "Pay" }),
    allow: () => {
      guard.reset();
      return true;
    },
  });
  await guard.observe("before");
  await assert.rejects(guard.before(click, noop), { name: "AbortError" });
  assert.deepEqual(events, ["ask"]);
  await guard.observe("before");
  guard.read = () => {
    guard.reset();
    return "after";
  };
  await assert.rejects(guard.after(click, false), { name: "AbortError" });
  assert.equal(guard.takeFrame(), null);
});
test("timeouts cancel a slow native request and discard its late result", async () => {
  const access = new Access(
    {
      snapshot: ({ signal }) =>
        new Promise((resolve) =>
          signal.addEventListener("abort", () => resolve(view(button))),
        ),
    },
    10,
  );
  assert.equal(await access.run("snapshot"), null);
});

test("open aliases resolve to listed programs and still run without review", () => {
  for (const text of ["Safari", "Google Chrome", "Finder", "System Settings"]) {
    const [step] = validate([{ action: "open", text }]);
    assert.equal(needsReview(step), false, text);
  }
});

test("a numbered control resolves to the center Openly read, never a model position", async () => {
  const other = { ...button, id: "second", name: "Send", x: 100, y: 80 };
  const { guard } = setup({ snapshot: () => view(button, other) });
  const hint = await guard.observe("before", true);
  assert.match(hint, /\[2,"button","Send",125,125\]/);
  const [first, second] = guard.resolve([
    { action: "click", control: 1 },
    { action: "double_click", control: 2 },
  ]);
  assert.deepEqual(first, { action: "click", x: 500, y: 500 });
  assert.deepEqual(second, { action: "double_click", x: 125, y: 125 });
  assert.throws(
    () => guard.resolve([{ action: "click", control: 3 }]),
    /isn’t on screen anymore/,
  );
  const typed = { action: "type", text: "hi" };
  assert.equal(guard.resolve([typed])[0], typed);
});
test("numbers can't resolve without a list the model was shown", async () => {
  const { guard } = setup();
  assert.throws(
    () => guard.resolve([{ action: "click", control: 1 }]),
    /Paused/,
  );
  await guard.observe("before");
  assert.throws(
    () => guard.resolve([{ action: "click", control: 1 }]),
    /Paused/,
  );
  await guard.observe("before", true);
  guard.resolve([{ action: "click", control: 1 }]);
  guard.reset();
  assert.throws(
    () => guard.resolve([{ action: "click", control: 1 }]),
    /Paused/,
  );
});
test("a control number is only valid on a click with no position", () => {
  validate([{ action: "click", control: 1 }]);
  validate([{ action: "right_click", control: 48 }]);
  for (const step of [
    { action: "click", control: 0 },
    { action: "click", control: 49 },
    { action: "click", control: 1.5 },
    { action: "click", control: "1" },
    { action: "click", control: 1, x: 10, y: 10 },
    { action: "type", text: "hi", control: 1 },
    { action: "move", x: 1, y: 1, control: 1 },
  ])
    assert.throws(() => validate([step]), /Invalid control/);
});
