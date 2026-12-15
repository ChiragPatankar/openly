const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  intent,
  ClickDetector,
  findPatch,
  matchLimit,
  validateSkill,
  SkillStore,
  describe,
} = require("../app/teach");
const { validate, internal } = require("../app/commands");

const skills = [{ name: "Weekly report" }, { name: "open standup notes" }];

test("teaching phrases start, finish and cancel", () => {
  assert.deepEqual(intent("Watch me"), { kind: "start", name: "" });
  assert.deepEqual(intent("watch me do weekly report."), {
    kind: "start",
    name: "weekly report",
  });
  assert.deepEqual(intent("teach me"), { kind: "start", name: "" });
  assert.deepEqual(intent("Done", { teaching: true }), { kind: "finish" });
  assert.deepEqual(intent("that's it", { teaching: true }), { kind: "finish" });
  assert.deepEqual(intent("cancel teaching", { teaching: true }), {
    kind: "cancel",
  });
  assert.equal(intent("done"), null, "done means nothing outside teaching");
});

test("while teaching, every other command is held back", () => {
  for (const text of ["scroll down", "delete everything", "do weekly report"])
    assert.deepEqual(intent(text, { teaching: true, skills }), {
      kind: "ignore",
    });
});

test("saved skills run by name, with or without a verb", () => {
  assert.equal(intent("do the weekly report", { skills }).skill, skills[0]);
  assert.equal(intent("Weekly report.", { skills }).skill, skills[0]);
  assert.equal(intent("run open standup notes", { skills }).kind, "run");
  assert.equal(intent("do something else", { skills }), null);
  assert.equal(intent("scroll down", { skills }), null);
  assert.equal(intent("forget weekly report", { skills }).kind, "forget");
  assert.equal(intent("list my skills", { skills }).kind, "list");
});

test("internal steps pass validation only alone and only as a Symbol", () => {
  const step = { action: "teach", [internal]: { kind: "list" } };
  assert.doesNotThrow(() => validate([step]));
  assert.throws(() => validate([step, { action: "wait" }]));
  // What a model could send: the same shape after JSON.
  assert.throws(() => validate([JSON.parse(JSON.stringify(step))]));
});

test("click detector reports clicks, double-clicks and drags", () => {
  const d = new ClickDetector();
  const at = (t, x, y, left = false, right = false) =>
    d.feed({ x, y, left, right, at: t });
  assert.equal(at(0, 100, 100), null);
  assert.equal(at(10, 100, 100, true).type, "press");
  assert.deepEqual(at(80, 101, 100), {
    type: "click",
    x: 100,
    y: 100,
    button: "left",
  });
  at(200, 101, 100, true);
  assert.equal(at(260, 101, 100).type, "double");
  at(2000, 300, 300, false, true);
  assert.equal(at(2050, 300, 300).button, "right");
  at(3000, 500, 500, true);
  assert.equal(at(3200, 560, 520).type, "drag");
});

function bitmap(width, height, paint) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const v = paint(x, y);
      data.set([v, v, v, 255], (y * width + x) * 4);
    }
  return { data, width, height };
}
function cut(image, left, top, w, h) {
  return bitmap(
    w,
    h,
    (x, y) => image.data[((top + y) * image.width + left + x) * 4],
  );
}

test("findPatch finds a target that moved, and rejects one that's gone", () => {
  // A plain screen with a distinctive "button" at (300, 120).
  const button = (x, y, bx, by) =>
    x >= bx && x < bx + 40 && y >= by && y < by + 20
      ? (x - bx) % 8 < 4
        ? 230
        : 40
      : 128;
  const before = bitmap(480, 300, (x, y) => button(x, y, 300, 120));
  const patch = cut(before, 290, 110, 60, 40);
  const moved = bitmap(480, 300, (x, y) => button(x, y, 100, 200));
  const found = findPatch(moved, patch, { near: { x: 290, y: 110 } });
  assert.ok(found.score < matchLimit, "score " + found.score);
  assert.ok(Math.abs(found.x - 120) <= 2 && Math.abs(found.y - 210) <= 2);
  const gone = bitmap(480, 300, () => 128);
  assert.ok(findPatch(gone, patch).score >= matchLimit);
});

test("skills validate their steps and keep only known fields", () => {
  const skill = validateSkill({
    name: "Weekly report",
    steps: [
      { action: "focus_app", app: "Notes" },
      {
        action: "click",
        x: 10.4,
        y: 990,
        control: { name: "New Note", role: "button" },
        extra: "dropped",
      },
      { action: "type", text: "Hello" },
      { action: "wait", seconds: 2 },
    ],
  });
  assert.equal(skill.steps[1].x, 10);
  assert.equal(skill.steps[1].extra, undefined);
  assert.equal(describe(skill.steps[1]), "Click “New Note”");
  assert.throws(() => validateSkill({ name: "", steps: skill.steps }));
  assert.throws(() => validateSkill({ name: "done", steps: skill.steps }));
  assert.throws(() =>
    validateSkill({ name: "x", steps: [{ action: "click", x: 2000, y: 0 }] }),
  );
  assert.throws(() =>
    validateSkill({
      name: "x",
      steps: [{ action: "focus_app", app: "/bin/sh" }],
    }),
  );
  assert.throws(() =>
    validateSkill({ name: "x", steps: [{ action: "shell", text: "rm" }] }),
  );
});

test("the store saves, replaces by name, skips damaged files and forgets", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skills-"));
  try {
    const store = new SkillStore(dir);
    assert.deepEqual(store.list(), []);
    store.save({
      name: "Weekly Report",
      steps: [{ action: "wait", seconds: 1 }],
    });
    store.save({
      name: "weekly report",
      steps: [{ action: "wait", seconds: 3 }],
    });
    fs.writeFileSync(path.join(dir, "broken.json"), "{not json");
    const list = store.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].steps[0].seconds, 3);
    store.remove("weekly report");
    assert.deepEqual(store.list(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("findPatch tells apart buttons that differ only in color", () => {
  // Yellow and green with nearly the same brightness, side by side.
  const W = 400,
    H = 120;
  const paint = (yellowAt) => {
    const data = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        let c = [128, 128, 128];
        const inside = (bx) => x >= bx && x < bx + 80 && y >= 40 && y < 80;
        if (inside(yellowAt)) c = [102, 209, 255];
        else if (inside(yellowAt === 40 ? 220 : 40)) c = [160, 214, 6];
        data.set([...c, 255], (y * W + x) * 4);
      }
    return { data, width: W, height: H };
  };
  const before = paint(40);
  const patch = { data: new Uint8Array(48 * 48 * 4), width: 48, height: 48 };
  for (let y = 0; y < 48; y++)
    for (let x = 0; x < 48; x++)
      for (let c = 0; c < 4; c++)
        patch.data[(y * 48 + x) * 4 + c] =
          before.data[((36 + y) * W + 56 + x) * 4 + c];
  // Swap the buttons. The yellow picture must follow the yellow button even
  // though the green one now sits where yellow used to be.
  const found = findPatch(paint(220), patch, { near: { x: 56, y: 36 } });
  assert.ok(found.score < matchLimit);
  // A flat yellow patch fits anywhere inside the yellow button (220–300).
  assert.ok(found.x >= 244 && found.x <= 276, "found at " + found.x);
});
