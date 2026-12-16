const test = require("node:test");
const assert = require("node:assert/strict");
const { messageRequest, pickChat, chatName } = require("../app/messaging");

test("message requests name a person and, optionally, the text", () => {
  for (const [text, want] of [
    ["message Alex", { name: "Alex" }],
    ["Message Alex saying hello", { name: "Alex", text: "hello" }],
    ["text Alex: running late", { name: "Alex", text: "running late" }],
    ["send Alex a message saying hi there", { name: "Alex", text: "hi there" }],
    [
      "send a message to Raunak Yadush saying ok",
      { name: "Raunak Yadush", text: "ok" },
    ],
    ["open the chat with Alex and type hello", { name: "Alex", text: "hello" }],
    ["open the chat with My notes", { name: "My notes" }],
    ["whatsapp mum saying call me", { name: "mum", text: "call me" }],
    ["message Alex on WhatsApp saying hello", { name: "Alex", text: "hello" }],
    [
      "Openly, message my notes saying test",
      { name: "my notes", text: "test" },
    ],
    [
      'message Alex saying "see you at 5"',
      { name: "Alex", text: "see you at 5" },
    ],
  ])
    assert.deepEqual(messageRequest(text), want, text);
});

test("other requests aren't messages", () => {
  for (const text of [
    "message me",
    "tell me a joke",
    "message",
    "text editor",
    "open chat",
    "open WhatsApp",
    "scroll down",
    "",
  ])
    assert.equal(messageRequest(text), null, text);
});

test("only a chat whose name matches is opened, never a near miss", () => {
  const rows = [
    "You",
    "Edit",
    "Raunak Yadush, 18 unread messages",
    "My notes (You)",
    "KDA Noon <> CBS",
    "Alex Smith",
    "Alex Jones",
    "Alexi",
  ].map((name) => ({ role: "button", name }));
  assert.equal(pickChat(rows, "raunak").name, "Raunak Yadush");
  assert.equal(pickChat(rows, "Raunak Yadush").name, "Raunak Yadush");
  assert.equal(pickChat(rows, "my notes").name, "My notes (You)");
  assert.equal(pickChat(rows, "Alexi").name, "Alexi");
  assert.deepEqual(pickChat(rows, "Alex"), {
    many: ["Alex Smith", "Alex Jones"],
  });
  assert.deepEqual(pickChat(rows, "Bob"), {});
  assert.deepEqual(pickChat(rows, "Ale"), {});
  // A link or other control with the name doesn't count.
  assert.deepEqual(pickChat([{ role: "link", name: "Bob" }], "Bob"), {});
  assert.equal(chatName("Mum, 1 unread message"), "Mum");
});
