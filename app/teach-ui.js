const $ = (id) => document.getElementById(id);
let steps = [];

function element(tag, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
}
function editable(step, index) {
  if (step.action === "type") {
    const field = element("textarea", {
      rows: 2,
      value: step.text || "",
      placeholder: step.placeholder
        ? "You typed something here. What should it type?"
        : "Text to type. Use a blank from the name, like {person}",
    });
    field.oninput = () => {
      step.text = field.value;
      step.placeholder = false;
      field.closest("li").classList.toggle("missing", !field.value);
    };
    return field;
  }
  if (step.action === "press") {
    const field = element("input", {
      value: step.text || "",
      placeholder: "e.g. primary+s or enter",
    });
    field.oninput = () => (step.text = field.value.trim());
    return field;
  }
  if (step.action === "wait") {
    const field = element("input", {
      type: "number",
      min: 1,
      max: 30,
      step: 1,
      value: step.seconds || 2,
    });
    field.oninput = () => (step.seconds = Number(field.value));
    return element("div", { className: "row" }, field, "seconds");
  }
  return null;
}
function label(step) {
  if (step.action === "type") return "Type";
  if (step.action === "press") return "Press keys";
  if (step.action === "wait") return "Wait";
  return step.label;
}
function render() {
  const list = $("steps");
  list.replaceChildren(
    ...steps.map((step, index) => {
      const body = element(
        "div",
        { className: "body" },
        element(
          "div",
          { className: "row" },
          ...(step.patch
            ? [
                element("img", {
                  className: "thumb",
                  src: step.patch.data,
                  alt: "",
                }),
              ]
            : []),
          element("span", { className: "label", textContent: label(step) }),
        ),
      );
      const field = editable(step, index);
      if (field) body.append(field);
      const tools = element("div", { className: "tools" });
      const tool = (text, title, fn, disabled = false) => {
        const b = element("button", { textContent: text, title, disabled });
        b.setAttribute("aria-label", title);
        b.onclick = fn;
        tools.append(b);
      };
      tool("↑", "Move up", () => move(index, -1), index === 0);
      tool("↓", "Move down", () => move(index, 1), index === steps.length - 1);
      tool("✕", "Delete step", () => {
        steps.splice(index, 1);
        render();
      });
      return element(
        "li",
        {
          className: step.action === "type" && !step.text ? "missing" : "",
        },
        body,
        tools,
      );
    }),
  );
}
function move(index, by) {
  const [step] = steps.splice(index, 1);
  steps.splice(index + by, 0, step);
  render();
}
document.querySelectorAll("[data-add]").forEach((button) => {
  button.onclick = () => {
    const action = button.dataset.add;
    steps.push(
      action === "wait" ? { action, seconds: 2 } : { action, text: "" },
    );
    render();
    $("steps").lastElementChild?.querySelector("input, textarea")?.focus();
  };
});
$("name").oninput = () =>
  ($("echo").textContent =
    $("name")
      .value.trim()
      .replace(/\{([^{}]{1,30})\}/g, (_, blank) => "‹" + blank.trim() + "›") ||
    "…");
$("cancel").onclick = () => teach.cancel();
document.onkeydown = (e) => {
  if (e.key === "Escape") teach.cancel();
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) $("save").click();
};
$("save").onclick = async () => {
  $("error").textContent = "";
  $("save").disabled = true;
  try {
    const result = await teach.save({
      name: $("name").value.trim(),
      steps: steps.map((s) =>
        Number.isInteger(s.from)
          ? { from: s.from, action: s.action }
          : {
              action: s.action,
              text: s.text,
              seconds: s.seconds,
              app: s.app,
              placeholder: !!s.placeholder,
            },
      ),
    });
    if (result?.error) $("error").textContent = result.error;
  } finally {
    $("save").disabled = false;
  }
};
teach.load().then((draft) => {
  if (!draft) return;
  steps = draft.steps.map((s, i) => ({
    ...s,
    from: ["click", "double_click", "right_click"].includes(s.action)
      ? i
      : undefined,
  }));
  $("name").value = draft.name || "";
  $("name").oninput();
  render();
  $("name").focus();
});
