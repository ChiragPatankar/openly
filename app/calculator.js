// "Open Calculator and add 5 and 3" is a fixed sequence of buttons, so it
// needs no model: Openly works out the keys and presses Calculator's own
// buttons by name. Also splits "open X and <rest>" so the app opens locally
// before anything else happens.

const words = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  hundred: 100,
  thousand: 1000,
};
const num = "(\\d+(?:\\.\\d+)?|\\.\\d+)";
const and = "(?:and|n|&|plus|to|with|,)";

function clean(text) {
  let t = String(text ?? "")
    .toLowerCase()
    .trim()
    .replace(/^(?:(?:hey,? )?openly,? )?/, "")
    .replace(/[?!.]+$/u, "")
    .replace(/(\d),(\d{3})\b/g, "$1$2")
    .replace(/[−–]/gu, "-")
    .replace(/[×]/gu, "*")
    .replace(/[÷]/gu, "/")
    .replace(/,/g, " , ")
    .replace(/\s+/g, " ")
    .trim();
  t = t.replace(
    new RegExp("\\b(" + Object.keys(words).join("|") + ")\\b", "g"),
    (w) => String(words[w]),
  );
  return t
    .replace(/^(?:(?:hey,? )?openly,? )?/, "")
    .replace(/^(?:please,? |can you |could you )+/, "")
    .replace(
      /^(?:what(?:'s| is)|how much is|calculate|compute|work out)\s+/,
      "",
    )
    .replace(/\s+(?:for me|please)$/, "")
    .replace(/\s*=\s*$/, "")
    .trim();
}

// Keys for Calculator, ending with "=", or null when the request isn't
// plain arithmetic.
function calculation(text) {
  const t = clean(text);
  if (!t || t.length > 120) return null;
  let parts;
  let m;
  const list = new RegExp(
    "^(?:add|sum|total|add up)(?: up)? " +
      num +
      "((?: " +
      and +
      "(?: " +
      and +
      ")? " +
      num +
      ")+)(?: together)?$",
  );
  if ((m = list.exec(t))) {
    const rest = [...m[2].matchAll(new RegExp(num, "g"))].map((x) => x[1]);
    parts = [m[1], ...rest].flatMap((n, i) => (i ? ["+", n] : [n]));
  } else if (
    (m = new RegExp(
      "^(?:subtract|take away|take) " + num + " from " + num + "$",
    ).exec(t))
  )
    parts = [m[2], "-", m[1]];
  else if (
    (m = new RegExp(
      "^(?:subtract|minus) " + num + " (?:and|n|minus|by|,) " + num + "$",
    ).exec(t))
  )
    parts = [m[1], "-", m[2]];
  else if (
    (m = new RegExp(
      "^multiply " + num + " (?:by|and|n|times|with|x|\\*) " + num + "$",
    ).exec(t))
  )
    parts = [m[1], "*", m[2]];
  else if (
    (m = new RegExp(
      "^divide " + num + " (?:by|over|and|n|/) " + num + "$",
    ).exec(t))
  )
    parts = [m[1], "/", m[2]];
  else {
    // An expression: 5 plus 3 times 2, 12.5 - 3, 7x6.
    const expr = t
      .replace(/\bmultiplied by\b|\btimes\b|(?<=\d)\s*x\s*(?=\d)/g, " * ")
      .replace(/\bdivided by\b|\bover\b/g, " / ")
      .replace(/\bplus\b/g, " + ")
      .replace(/\bminus\b/g, " - ")
      .replace(/\s+/g, " ")
      .trim();
    if (!new RegExp("^" + num + "(?: ?[-+*/] ?" + num + ")+$").test(expr))
      return null;
    parts = expr.match(/\d+(?:\.\d+)?|\.\d+|[-+*/]/g);
  }
  return [...parts.flatMap((p) => (/[-+*/]/.test(p) ? [p] : [...p])), "="];
}

// Calculator's accessibility names for each key on macOS and Windows.
const names = {
  "+": ["Add", "Plus"],
  "-": ["Subtract", "Minus"],
  "*": ["Multiply", "Multiply by"],
  "/": ["Divide", "Divide by"],
  "=": ["Equals"],
  ".": ["Point", "Decimal", "Decimal separator"],
};
const spelled = [
  "Zero",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
];
const keyNames = (key) =>
  names[key] ?? (/^\d$/.test(key) ? [key, spelled[key]] : []);
function findKey(controls, key) {
  const wanted = keyNames(key).map((n) => n.toLowerCase());
  return controls.find(
    (c) => c.role === "button" && wanted.includes(c.name.toLowerCase()),
  );
}
const findClear = (controls) =>
  controls.find((c) => c.role === "button" && /^(?:all )?clear$/i.test(c.name));
const shown = (keys) =>
  keys
    .join("")
    .replace(/([-+*/=])/g, " $1 ")
    .replace(/\*/g, "×")
    .replace(/\//g, "÷")
    .replace(/\s+/g, " ")
    .trim();

// "Open WhatsApp and …", "open Calculator, then …". Returns the text of each
// part when the first one is "open <something>"; the caller decides whether
// that part is a local open command.
const joiner =
  /\s*,\s*(?:and\s+)?(?:then\s+)?|\s+and\s+(?:then\s+)?|\s+then\s+/giu;
function splitOpen(input) {
  const text = String(input ?? "")
    .trim()
    .replace(/^(?:(?:hey,? )?openly[,.]? )?(?:please,? )?/iu, "");
  if (!/^open\s/iu.test(text)) return [];
  const out = [];
  for (const m of text.matchAll(joiner)) {
    const rest = text.slice(m.index + m[0].length).trim();
    if (rest) out.push([text.slice(0, m.index).trim(), rest]);
  }
  return out;
}
// "Add 5 and 3 in Calculator", "use the calculator to add 5 and 3".
function inCalculator(input) {
  const t = String(input ?? "").trim();
  const m =
    /^(?:use|using|with|on|in) (?:the )?calc(?:ulator)? (?:to |and )?(.+)$/iu.exec(
      t,
    ) ||
    /^(.+?),? (?:in|on|using|with) (?:the )?calc(?:ulator)?[.?!]*$/iu.exec(t);
  return m && calculation(m[1]) ? m[1] : null;
}

module.exports = {
  calculation,
  findKey,
  findClear,
  shown,
  splitOpen,
  inCalculator,
};
