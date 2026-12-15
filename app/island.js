// Live progress inside the island: the steps of a skill as it runs, or the
// clicks recorded so far while teaching. The main process sends a plain
// summary; everything here is text, never markup.
(() => {
  const box = $("progress");
  let hideTimer;
  function render(p) {
    clearTimeout(hideTimer);
    if (!p || typeof p !== "object") {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.classList.toggle("recording", p.mode === "teach");
    $("progressTitle").textContent = String(p.title || "");
    $("progressCount").textContent = String(p.count || "");
    const total = Number(p.total) || 0;
    const done = Math.min(total, Number(p.done) || 0);
    $("progressBar").style.width =
      (total ? Math.round((100 * done) / total) : 0) + "%";
    const steps = Array.isArray(p.steps) ? p.steps.slice(0, 6) : [];
    $("progressSteps").replaceChildren(
      ...steps.map((s) => {
        const li = document.createElement("li");
        li.className = ["done", "now", "more"].includes(s?.state)
          ? s.state
          : "";
        li.textContent = String(s?.label || "");
        return li;
      }),
    );
    $("progressHint").textContent = String(p.hint || "");
    $("progressHint").hidden = !p.hint;
    if (p.finished) hideTimer = setTimeout(() => (box.hidden = true), 2600);
  }
  sky.on("ui", (name, data) => {
    if (name === "progress") render(data);
    else if (name === "reset") render(null);
  });
})();
