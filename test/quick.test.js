const test = require("node:test");
const assert = require("node:assert/strict");
const { clickTarget, pickControl } = require("../app/quick");

test("click commands name a control", () => {
  for (const [text, name] of [
    ["click Save", "Save"],
    ["Click the Send button.", "Send"],
    ["please tap New note", "New note"],
    ["press the “Share” button", "Share"],
    ["select the Reports tab", "Reports"],
    ["click on Add to cart", "Add to cart"],
  ])
    assert.equal(clickTarget(text), name, text);
  for (const text of [
    "click it",
    "click here",
    "scroll down",
    "what does this error mean?",
    "save the file",
  ])
    assert.equal(clickTarget(text), null, text);
});

test("only one exact match is clicked", () => {
  const items = [
    { name: "Save…", role: "button" },
    { name: "Save as", role: "button" },
    { name: "Share", role: "button" },
    { name: "OK", role: "button" },
    { name: "ok", role: "button" },
  ];
  assert.equal(pickControl(items, "save").name, "Save…");
  assert.equal(pickControl(items, "Share").name, "Share");
  assert.equal(pickControl(items, "sav"), null, "no partial matches");
  assert.equal(pickControl(items, "OK"), null, "ambiguous");
  assert.equal(pickControl([], "Save"), null);
});
