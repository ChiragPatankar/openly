const test = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const { Visibility, watchActiveWindow } = require("../app/visibility");

function fakeWindow() {
  let destroyed = false;
  let visible = true;
  let focused = false;
  const assertAlive = () => {
    if (destroyed) throw new TypeError("Object has been destroyed");
  };
  return {
    isDestroyed: () => destroyed,
    isVisible: () => {
      assertAlive();
      return visible;
    },
    isFocused: () => {
      assertAlive();
      return focused;
    },
    getBounds: () => {
      assertAlive();
      return { x: 0, y: 0, width: 480, height: 94 };
    },
    hide: () => {
      assertAlive();
      visible = false;
    },
    showInactive: () => {
      assertAlive();
      visible = true;
    },
    protected: false,
    setContentProtection(value) {
      assertAlive();
      this.protected = value;
    },
    setFocused: (value) => {
      focused = value;
    },
    destroy: () => {
      destroyed = true;
    },
  };
}

test("Visibility.park ignores a destroyed window instead of throwing", () => {
  const win = fakeWindow();
  const visibility = new Visibility(win);
  assert.equal(visibility.park(), true);
  visibility.restore();
  win.destroy();
  assert.equal(visibility.park(), false);
  assert.doesNotThrow(() => visibility.restore());
});

test("watchActiveWindow polls unfocused live windows and stops safely on destroy or stop()", async () => {
  const win = fakeWindow();
  let reads = 0;
  const stop = watchActiveWindow(
    win,
    () => {
      reads++;
    },
    10,
  );
  await delay(35);
  assert.ok(reads >= 1);

  win.setFocused(true);
  const whileFocused = reads;
  await delay(30);
  assert.equal(reads, whileFocused);

  win.setFocused(false);
  win.destroy();
  await delay(30);
  assert.equal(reads, whileFocused);
  stop();
});

test("watchActiveWindow cleanup stops polling immediately", async () => {
  const win = fakeWindow();
  let reads = 0;
  const stop = watchActiveWindow(
    win,
    () => {
      reads++;
    },
    10,
  );
  stop();
  await delay(30);
  assert.equal(reads, 0);
});

test("Visibility.shield keeps the island on screen but out of screenshots", () => {
  const win = fakeWindow();
  const visibility = new Visibility(win);
  assert.equal(visibility.shield("darwin"), true);
  assert.equal(win.isVisible(), true);
  assert.equal(win.protected, true);
  visibility.restore();
  assert.equal(win.protected, false);

  // Linux cannot exclude a window from capture, so it hides it instead.
  assert.equal(visibility.shield("linux"), true);
  assert.equal(win.isVisible(), false);
  visibility.restore();
  assert.equal(win.isVisible(), true);

  visibility.shield("win32");
  win.destroy();
  assert.doesNotThrow(() => visibility.restore());
  assert.equal(visibility.shield("darwin"), false);
});
