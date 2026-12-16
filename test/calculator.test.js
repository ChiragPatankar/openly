const test = require("node:test");
const assert = require("node:assert/strict");
const {
  calculation,
  findKey,
  findClear,
  shown,
  splitOpen,
  inCalculator,
} = require("../app/calculator");

const keys = (text) => {
  const k = calculation(text);
  return k && shown(k);
};

test("spoken arithmetic becomes Calculator keys", () => {
  for (const [text, want] of [
    ["add 5 n 3", "5 + 3 ="],
    ["Add 5 and 3.", "5 + 3 ="],
    ["add five and three", "5 + 3 ="],
    ["add 2, 3 and 4", "2 + 3 + 4 ="],
    ["what is 12 times 4?", "12 × 4 ="],
    ["multiply 6 by 7", "6 × 7 ="],
    ["divide 10 by 2", "10 ÷ 2 ="],
    ["subtract 3 from 10", "10 - 3 ="],
    ["5 plus 3 times 2", "5 + 3 × 2 ="],
    ["12.5 - 3", "12.5 - 3 ="],
    ["7x6", "7 × 6 ="],
    ["what's 1,250 plus 50", "1250 + 50 ="],
    ["Openly, calculate 5+3", "5 + 3 ="],
  ])
    assert.equal(keys(text), want, text);
  assert.deepEqual(calculation("add 12 and 3"), ["1", "2", "+", "3", "="]);
});

test("anything that isn't plain arithmetic is left alone", () => {
  for (const text of [
    "open the chat",
    "add Alex to the group",
    "hello",
    "5",
    "scroll down 5",
    "type 5 plus 3",
    "",
  ])
    assert.equal(calculation(text), null, text);
});

test("keys map to Calculator's button names on macOS and Windows", () => {
  const mac = ["7", "Add", "Equals", "Point", "Clear"].map((name) => ({
    role: "button",
    name,
  }));
  assert.equal(findKey(mac, "7").name, "7");
  assert.equal(findKey(mac, "+").name, "Add");
  assert.equal(findKey(mac, ".").name, "Point");
  assert.equal(findKey(mac, "8"), undefined);
  assert.equal(findClear(mac).name, "Clear");
  const windows = ["Seven", "Plus", "Equals"].map((name) => ({
    role: "button",
    name,
  }));
  assert.equal(findKey(windows, "7").name, "Seven");
  assert.equal(findKey(windows, "+").name, "Plus");
  // Only buttons count, never a label that happens to match.
  assert.equal(findKey([{ role: "link", name: "Add" }], "+"), undefined);
});

test("a request that starts by opening an app splits after the app", () => {
  assert.deepEqual(splitOpen("Open calculator and add 5 n 3"), [
    ["Open calculator", "add 5 n 3"],
  ]);
  assert.deepEqual(splitOpen("open WhatsApp, then search for Alex")[0], [
    "open WhatsApp",
    "search for Alex",
  ]);
  assert.deepEqual(splitOpen("Openly, open Safari and then scroll down")[0], [
    "open Safari",
    "scroll down",
  ]);
  assert.deepEqual(splitOpen("scroll down and open Safari"), []);
  assert.deepEqual(splitOpen("open Safari"), []);
  assert.equal(inCalculator("add 5 and 3 in calculator"), "add 5 and 3");
  assert.equal(
    inCalculator("use the calculator to multiply 6 by 7"),
    "multiply 6 by 7",
  );
  assert.equal(inCalculator("draw a cat in calculator"), null);
});
