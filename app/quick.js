// Quick clicks: "click Save", "press the Send button", "tap New note".
// When the active window has exactly one control with that name, Openly
// clicks it directly from the accessibility tree, in milliseconds, with no
// screenshot and no model. Anything less certain goes to the model as usual.

const verbs = "click|tap|hit|press|select|choose";
const kinds = "button|tab|link|menu item|item|checkbox|option|switch";
const pattern = new RegExp(
  `^(?:please,? )?(?:${verbs})(?: on)? (?:the )?(.{1,80}?)(?: (?:${kinds}))?\\s*[.!]?$`,
  "i",
);

// The control name a command asks for, or null.
function clickTarget(text) {
  if (typeof text !== "string") return null;
  const match = pattern.exec(text.trim());
  if (!match) return null;
  const name = match[1].replace(/^["“']+|["”']+$/g, "").trim();
  if (!name || /^(?:it|this|that|here|there|me|him|her|them)$/i.test(name))
    return null;
  return name;
}

const normal = (name) =>
  name
    .toLowerCase()
    .replace(/(?:…|\.\.\.|:)\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();

// The one control whose name matches exactly (ignoring case, spacing and a
// trailing "…"), or null when there's none or more than one.
function pickControl(items, name) {
  const wanted = normal(name);
  const matches = (items || []).filter((i) => normal(i.name) === wanted);
  return matches.length === 1 ? matches[0] : null;
}

module.exports = { clickTarget, pickControl };
