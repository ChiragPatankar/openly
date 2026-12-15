// Private mode in the bar: the lock badge, the Preferences switch and the
// list of connections it refused. The main process does the enforcing.
(() => {
  const local = ["ollama", "studio", "minicpm"];
  let state = { enabled: false, count: 0, recent: [] };
  function hint() {
    if (!state.enabled)
      return tr(
        "Off. Cloud connections and update checks are allowed when you choose them.",
      );
    if (!state.count)
      return tr(
        "Only this computer: Ollama, Whisper and local files. Update checks are off. Nothing has tried to leave.",
      );
    return (
      tr("Blocked {count} outside connections", { count: state.count }) +
      (state.recent.length ? ": " + state.recent.join(", ") : "") +
      ". " +
      tr("Nothing left this computer.")
    );
  }
  function render() {
    $("lock").hidden = !state.enabled;
    $("privateMode").checked = state.enabled;
    $("privateHint").textContent = hint();
    $("privateHint").classList.toggle(
      "blocked",
      state.enabled && !!state.count,
    );
    for (const option of $("provider").options)
      option.disabled = state.enabled && !local.includes(option.value);
    $("chooseSetup").hidden = state.enabled;
    $("checkUpdates").disabled = state.enabled;
    $("updateStatus").textContent = state.enabled
      ? tr("Update checks are off in Private mode.")
      : tr("Updates from GitHub");
  }
  function update(summary) {
    if (!summary || typeof summary !== "object") return;
    state = {
      enabled: summary.enabled === true,
      count: Number(summary.count) || 0,
      recent: Array.isArray(summary.recent) ? summary.recent : [],
    };
    render();
  }
  sky.on("ui", (name, data) => {
    if (name === "privacy") update(data);
  });
  // Refresh whenever settings open, so the count is current.
  $("gear").addEventListener("click", () =>
    sky.invoke("privacy").then(update, () => {}),
  );
  $("privateMode").onchange = async () => {
    const toggle = $("privateMode");
    toggle.disabled = true;
    try {
      const next = await sky.invoke("privateMode", toggle.checked);
      prefs = next;
      update(next.privacy);
      if (!$("settings").hidden && $("provider").value !== next.provider) {
        $("provider").value = next.provider;
        $("provider").onchange?.();
      }
      displayModel(next.provider, next.models[next.provider]);
      $("identity").hidden = !$("settings").hidden || !next.onboarded;
    } catch (e) {
      toggle.checked = state.enabled;
      warning(message(e));
    } finally {
      toggle.disabled = false;
    }
  };
  sky.invoke("privacy").then(update, () => {});
})();
