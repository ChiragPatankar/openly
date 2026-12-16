// "Message Alex saying hello" is a fixed recipe in WhatsApp: search, open the
// chat whose name matches, type. Openly never presses Return: you send.

const person =
  "([\\p{L}\\p{N}][\\p{L}\\p{N}'’.&-]*(?: [\\p{L}\\p{N}'’.&()-]+){0,3}?)";
const app = "(?:,? (?:on|in|via|using) whatsapp)?";
const saying =
  "(?:,? (?:and |then )?(?:saying|that says|to say|say|and say|type|write|tell (?:him|her|them))[,:]? |: ?)";
const patterns = [
  // open the chat with Alex (on WhatsApp) (and type hello)
  new RegExp(
    "^(?:open |go to |show |find )?(?:the |my )?(?:whatsapp )?(?:chat|conversation|messages) with " +
      person +
      app +
      "(?:" +
      saying +
      "(.+))?$",
    "iu",
  ),
  // message / text / whatsapp Alex (saying hello)
  new RegExp(
    "^(?:message|text|whatsapp|msg|dm) " +
      person +
      app +
      "(?:" +
      saying +
      "(.+))?$",
    "iu",
  ),
  // send a message to Alex (saying hello)
  new RegExp(
    "^send (?:a )?(?:whatsapp )?(?:message|text|msg) to " +
      person +
      app +
      "(?:" +
      saying +
      "(.+))?$",
    "iu",
  ),
  // send Alex a message (saying hello)
  new RegExp(
    "^send " +
      person +
      " (?:a )?(?:whatsapp )?(?:message|text|msg)" +
      app +
      "(?:" +
      saying +
      "(.+))?$",
    "iu",
  ),
];
const notPeople =
  /^(?:me|myself|him|her|them|it|this|that|everyone|everybody|all|someone|somebody|the|a|an|editor|edit)$/iu;

// { name, text? } for a request to open or write in a chat, else null.
function messageRequest(input) {
  const text = String(input ?? "")
    .trim()
    .replace(
      /^(?:(?:hey,? )?openly[,.]? )?(?:please,? )?(?:can you |could you )?/iu,
      "",
    )
    .replace(/[.!]+$/u, "")
    .replace(/,? please$/iu, "")
    .trim();
  if (!text || text.length > 300) return null;
  for (const pattern of patterns) {
    const m = pattern.exec(text);
    if (!m) continue;
    const name = m[1].trim();
    if (notPeople.test(name) || /^whatsapp$/iu.test(name)) return null;
    const message = m[2]?.trim().replace(/^["“'](.*)["”']$/u, "$1");
    return message ? { name, text: message } : { name };
  }
  return null;
}

const fold = (s) =>
  String(s ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
// WhatsApp names chat rows "Alex, 2 unread messages".
const chatName = (label) =>
  String(label ?? "")
    .replace(/,\s*\d+ unread messages?\b.*$/iu, "")
    .trim();
// The chat to open: one whose name is the name asked for, or starts with it
// as whole words. { item } for one match, { many } for several, or {}.
function pickChat(controls, name) {
  const want = fold(name);
  if (!want) return {};
  const rows = controls.filter((c) => c.role === "button");
  const exact = rows.filter((c) => fold(chatName(c.name)) === want);
  if (exact.length === 1)
    return { item: exact[0], name: chatName(exact[0].name) };
  const close = exact.length
    ? exact
    : rows.filter((c) => fold(chatName(c.name)).startsWith(want + " "));
  if (close.length === 1)
    return { item: close[0], name: chatName(close[0].name) };
  if (close.length > 1)
    return { many: [...new Set(close.map((c) => chatName(c.name)))] };
  return {};
}

module.exports = { messageRequest, pickChat, chatName };
