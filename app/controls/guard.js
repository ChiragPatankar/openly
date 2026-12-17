const { setTimeout: wait } = require("node:timers/promises");
const {
  controlMap,
  hints,
  hit,
  pointTarget,
  findLabel,
  listed,
} = require("./map");

const uncertain =
  "No visible change. Inspect the next image. Do not repeat this input or assume it worked.";
const changed =
  "The screen changed. Check the result in the new image before continuing.";
const safeKey =
  /^(?:tab|shift\+tab|escape|left|right|up|down|home|end|pageup|pagedown|primary\+[lfta=\-1-9]|ctrl\+(?:shift\+)?tab)$/i;

// A model cannot grant itself permission with a "confirmed" flag or a reply.
// Unknown targets get the same review as explicitly sensitive ones.
function centerButton(step, item) {
  return (
    step.action === "click" &&
    item?.role === "button" &&
    Math.abs(step.x - item.x) <= 1 &&
    Math.abs(step.y - item.y) <= 1
  );
}
// Clicks that send, delete, pay or buy, sign in or out, or change access ask
// when "Ask before every click" is off.
const risky =
  /\b(?:send|delete|remove|erase|trash|discard|pay(?:ment)?|buy|purchase|check ?out|order|(?:un)?subscri(?:be|ption)|upgrade|renew|coverage|(?:free |start (?:a |your )?(?:free )?)trial|add to (?:cart|bag|basket)|donate|reserve|redeem|enroll|agree|transfer|withdraw|submit|post|publish|share|tweet|reply|forward|invite|accept|approve|allow|grant|confirm|sign (?:in|out|up)|log ?(?:in|out)|password|install|uninstall|format|reset|wipe|block|report|leave|call)\b|전송|보내기|삭제|결제|구매|로그아웃|发送|發送|删除|刪除|支付|购买|購買|退出|升级|升級|订阅|訂閱|구독|업그레이드/iu;
const riskyClick = (item) => !!item && risky.test(item.name ?? "");
function needsReview(step, item, { everyClick = true } = {}) {
  if (step.action.includes("click"))
    // A control's name comes from the active app and cannot establish intent,
    // but a risky name is reason enough to ask.
    return everyClick || riskyClick(item);
  if (step.action === "press") return !safeKey.test(step.text);
  return ["record", "copy_region", "type"].includes(step.action);
}
const mutates = (s) =>
  s.action.includes("click") ||
  ["type", "press", "scroll", "open"].includes(s.action);
function signature({ action, x, y, dy, text }, item) {
  if (action.includes("click"))
    return JSON.stringify([
      action,
      ...(item
        ? [item.target.window, item.target.control.id]
        : [Math.round(x / 5), Math.round(y / 5)]),
    ]);
  if (action === "scroll") return JSON.stringify([action, dy]);
  return JSON.stringify([action, text]);
}
const stale = () => {
  throw Error("Paused · The target changed. Ask again.");
};

class Guard {
  constructor({
    access,
    bounds,
    read,
    approve,
    patchMatches,
    showLabel,
    everyClick = () => true,
    delay = wait,
  }) {
    Object.assign(this, {
      access,
      bounds,
      read,
      approve,
      patchMatches,
      showLabel,
      everyClick,
      delay,
    });
    this.reset();
  }
  reset() {
    this.controller?.abort();
    this.controller = new AbortController();
    this.access.close();
    this.observation = this.retry = this.cached = this.attempt = null;
    this.unverified = false;
  }
  get signal() {
    return this.controller.signal;
  }
  map() {
    const bounds = this.bounds();
    if (!bounds) return Promise.resolve([]);
    return this.access.run("snapshot").then((s) => controlMap(s, bounds));
  }
  async point(text) {
    const label = pointTarget(text);
    if (!label) return false;
    const { signal } = this;
    const item = findLabel(await this.map(), label);
    if (
      !item ||
      signal.aborted ||
      !(await this.access.run("matches", item.target)) ||
      signal.aborted
    )
      return false;
    this.showLabel({ action: "label", text: label, x: item.x, y: item.y });
    return true;
  }
  // Start a read only for a command, never for idle live video. Without
  // permission to share labels, model inference starts without waiting for it.
  async observe(frame, share = false) {
    if (!frame) {
      this.observation = null;
      this.access.close();
      return "";
    }
    const current = (this.observation = { frame, map: this.map() });
    if (!share) return "";
    const controls = await current.map;
    if (this.observation !== current) return "";
    const text = hints(controls);
    // Only a list the model was shown can be referred to by number.
    if (text) current.listed = controls.slice(0, listed);
    return text;
  }
  // Turn "click control 12" into a click at the center of the control that
  // was 12th in the list sent with the current image. Positions come from
  // Openly's own accessibility read, never from the model.
  resolve(steps) {
    const shown = this.observation?.listed;
    return steps.map((step) => {
      if (step.control == null) return step;
      const item = shown?.[step.control - 1];
      if (!item)
        throw Error(
          "Paused · That control isn’t on screen anymore. Ask again.",
        );
      const { control: _, ...rest } = step;
      return { ...rest, x: item.x, y: item.y };
    });
  }
  takeFrame() {
    const cached = this.cached;
    this.cached = null;
    return cached && performance.now() - cached.at < 180 ? cached.frame : null;
  }
  async before(step, check) {
    const { signal, observation } = this;
    this.cached = null;
    signal.throwIfAborted();
    if (this.unverified && !observation?.map && mutates(step))
      throw Error("Paused · Waiting for a new screen.");
    const click = step.action.includes("click");
    const item =
      click && step.x != null && observation
        ? hit(await (observation.map ??= this.map()), step.x, step.y)
        : null;
    signal.throwIfAborted();
    if (mutates(step)) {
      this.attempt = signature(step, item);
      if (this.attempt === this.retry)
        throw Error("Paused · That action had no visible effect.");
    }
    const review = needsReview(step, item, { everyClick: this.everyClick() });
    if (!click && !review) return {};
    await check();
    const frame = observation?.frame ?? (await this.read());
    if (!observation) this.observation = { frame, map: null };
    signal.throwIfAborted();
    if (!frame) stale();
    if (review) {
      if (!(await this.approve({ step, item, frame, signal })))
        throw Error("Action cancelled");
      signal.throwIfAborted();
      await this.delay(85);
      signal.throwIfAborted();
      await check(true);
    }
    // A target must still look as it did in the proposal after confirmation.
    // This also protects unlabelled controls and apps with no accessibility API.
    {
      const now = await this.read();
      signal.throwIfAborted();
      if (!this.patchMatches(frame, now, step)) stale();
    }
    await check();
    if (!item) return { frame };
    if (centerButton(step, item)) {
      // Native activation can await a slow app. Preserve takeover while it runs.
      let paused;
      const poll = setInterval(
        () =>
          Promise.resolve()
            .then(() => check())
            .catch((error) => {
              if (!signal.aborted && !paused) {
                paused = error;
                this.access.close();
              }
            }),
        35,
      );
      let ok;
      try {
        ok = await this.access.run("press", { ...item.target, check });
      } finally {
        clearInterval(poll);
      }
      if (paused) throw paused;
      signal.throwIfAborted();
      // A timed-out activation may have succeeded. Never send a second click.
      if (!ok)
        throw Error(
          "Paused · Couldn’t confirm this button. No second click was sent.",
        );
      // "sent": the app took the press but answered late. The screen check
      // after it decides whether it worked.
      return ok === "sent"
        ? { pressed: true, unconfirmed: true }
        : { pressed: true };
    }
    return { frame, target: item.target };
  }
  async recheck({ target, frame }, step) {
    const { signal } = this;
    if (target && !(await this.access.run("matches", target))) stale();
    signal.throwIfAborted();
    const now = await this.read();
    signal.throwIfAborted();
    if (!this.patchMatches(frame, now, step)) stale();
  }
  async after(step, more) {
    if (!mutates(step)) return "";
    const { signal, observation } = this;
    if (!observation) return "";
    const next = async () => {
      signal.throwIfAborted();
      const frame = await this.read();
      signal.throwIfAborted();
      if (!frame) throw Error("No current screen. Paused.");
      return frame;
    };
    let frame = await next();
    // Pay for another sample only if the first frame looks unchanged.
    if (frame === observation.frame) {
      await this.delay(120);
      frame = await next();
    }
    this.unverified = frame === observation.frame;
    this.retry = this.unverified ? this.attempt : null;
    this.cached = { frame, at: performance.now() };
    // Another complete call can arrive in this same model response.
    // Keep its baseline, but never reuse the previous control identities.
    this.observation = { frame, map: null };
    return this.unverified
      ? uncertain + (more ? " Remaining actions were skipped." : "")
      : changed;
  }
}
module.exports = { Guard, needsReview, riskyClick, mutates };
