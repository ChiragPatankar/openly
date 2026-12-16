// Only restore a window we parked ourselves. User-initiated hides take priority.
class Visibility {
  constructor(win) {
    this.win = win;
  }
  park(point) {
    if (this.win.isDestroyed() || !this.win.isVisible() || this.win.isFocused())
      return false;
    if (point) {
      const b = this.win.getBounds();
      if (
        point.x < b.x ||
        point.y < b.y ||
        point.x >= b.x + b.width ||
        point.y >= b.y + b.height
      )
        return false;
    }
    this.parked = true;
    this.win.hide();
    return true;
  }
  // Keeps the window on screen but out of screenshots while Openly looks, so
  // it no longer vanishes after every spoken command. Linux has no capture
  // protection, so the window is hidden there instead.
  shield(platform = process.platform) {
    if (this.win.isDestroyed() || !this.win.isVisible()) return false;
    if (platform === "linux") return this.park();
    this.win.setContentProtection(true);
    this.shielded = true;
    return true;
  }
  restore() {
    if (this.shielded) {
      this.shielded = false;
      if (!this.win.isDestroyed()) this.win.setContentProtection(false);
    }
    if (!this.parked) return;
    this.parked = false;
    if (!this.win.isDestroyed() && !this.win.isVisible())
      this.win.showInactive();
  }
}

function watchActiveWindow(win, onActive, intervalMs = 200) {
  const timer = setInterval(() => {
    if (win.isDestroyed()) {
      clearInterval(timer);
      return;
    }
    if (!win.isFocused()) onActive();
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

module.exports = { Visibility, watchActiveWindow };
