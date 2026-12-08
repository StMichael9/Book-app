// The design-values check (`npm run lint:design`): colours, spacing, radius, type size, line height, durations and easings may only come
// from the design tokens (src/styles/ui-v2/tokens.css and the --bv-* theme tokens).
//
// It scans every src/styles/**/*.css file except tokens.css (and the custom-property definitions in bookvane.css, which are the token
// blocks), every style={{…}} in src/**/*.{js,jsx}, and every className string for Tailwind arbitrary values (p-[13px], text-[#fff]).
// Existing files sit on a debt list (design-debt.json) whose counts can only go down; any new violation fails.
//
//   node scripts/check-design-values.mjs                  compare with the debt file (on a PR, the one on the base branch)
//   node scripts/check-design-values.mjs --write-debt     rewrite design-debt.json from today's counts (lowering only, unless --init)
//   BASE_REF=v3 node scripts/check-design-values.mjs      read the base branch's debt file with `git show origin/$BASE_REF:…`
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEBT_FILE = "design-debt.json";
const posix = path => path.split(sep).join("/");

// ---- What counts ----
const NAMED_COLOURS = new Set(("aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan "
  + "darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet "
  + "deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush "
  + "lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime "
  + "limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite "
  + "navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon "
  + "sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen").split(" "));
const COLOUR_PROPS = /^(color|background(-color|-image)?|border(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-color)?|outline(-color)?|box-shadow|text-shadow|fill|stroke|caret-color|accent-color|text-decoration(-color)?|column-rule(-color)?|scrollbar-color|-webkit-text-fill-color|-webkit-tap-highlight-color|mask(-image)?|-webkit-mask-image|filter|drop-shadow)$/;
// Size properties: px and rem are not allowed (0, 1px and 2px are). Widths and heights are not in v1.
const SIZE_PROPS = /^(margin(-[a-z-]+)?|padding(-[a-z-]+)?|gap|row-gap|column-gap|inset(-[a-z-]+)?|top|right|bottom|left|(border-)?([a-z]+-)?radius|border-[a-z-]*radius|font-size|line-height|font)$/;
const MOTION_PROPS = /^(transition(-duration|-timing-function|-delay)?|animation(-duration|-timing-function|-delay)?)$/;
const EASING = /(?<![\w-])(ease-in-out|ease-in|ease-out|ease|linear)(?![\w-])|cubic-bezier\(|steps\(/;
const TIME = /(^|[^\w.-])\d*\.?\d+m?s\b/;
const SIZE = /(^|[^\w.])-?(\d*\.?\d+)(px|rem)\b/g;
const COLOUR_FUNCTION = /\b(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\(/;
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const OK_SIZE = new Set(["0", "1px", "2px"]);
const SPACE = { 4: 1, 8: 2, 12: 3, 16: 4, 20: 5, 24: 6, 32: 8, 40: 10, 48: 12, 64: 16 };

// Removes var(...) (whose names may contain words like green) and quoted strings, leaving the literal values.
const literals = value => {
  let out = "", depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    if (depth === 0 && value.startsWith("var(", i)) { depth = 1; i += 3; continue; }
    if (depth > 0) { if (value[i] === "(") depth += 1; else if (value[i] === ")") depth -= 1; continue; }
    out += value[i];
  }
  return out.replace(/"[^"]*"|'[^']*'/g, '""').replace(/url\([^)]*\)/g, "url()");
};

// A violation is { line, value, fix }.
export function checkDeclaration(property, rawValue, line) {
  const prop = property.trim().toLowerCase(), found = [], value = literals(rawValue);
  if (prop.startsWith("--")) {
    // A custom property may hold a literal only in tokens.css and the token blocks of bookvane.css. Anywhere else it is judged by the
    // kind of value its name suggests, or by the colour, size and time rules together when the name does not say.
    const name = prop.slice(2), seen = new Set(), add = list => { for (const item of list) if (!seen.has(item.value)) { seen.add(item.value); found.push(item); } };
    const colourName = /colou?r|(^|-)bg(-|$)|background|(^|-)ink(-|$)|tint|border|shadow|fill|stroke/.test(name);
    const sizeName = /gap|space|spacing|pad|margin|inset|offset|radius|font|leading|line-height|(^|-)(top|left|right|bottom)(-|$)/.test(name);
    const motionName = /dur|duration|delay|ease|easing|speed|transition|animation/.test(name);
    const dimensionName = /width|height|size|(^|-)(w|h)(-|$)/.test(name);
    const as = (target, text) => checkDeclaration(target, text, line);
    if (colourName) add(as("color", rawValue));
    if (sizeName) add(as(/radius/.test(name) ? "border-radius" : /font|leading|line-height/.test(name) ? "font-size" : "padding", rawValue));
    if (motionName) add(as("transition", rawValue));
    if (!colourName && !sizeName && !motionName) { add(as("color", rawValue)); if (!dimensionName) add(as("padding", rawValue)); add(as("transition", rawValue)); }
    return found;
  }
  if (COLOUR_PROPS.test(prop)) {
    const colour = HEX.exec(value)?.[0] || COLOUR_FUNCTION.exec(value)?.[0];
    if (colour) found.push({ line, value: colour, fix: "a colour token (var(--bv-ink), --bv-green, --bv-soft, --bv-line …); mix with color-mix(in srgb, var(--bv-…) n%, transparent)" });
    else for (const word of value.toLowerCase().match(/[a-z]+/g) || []) if (NAMED_COLOURS.has(word)) found.push({ line, value: word, fix: "a colour token (var(--bv-…))" });
  }
  if (SIZE_PROPS.test(prop)) {
    for (const match of value.matchAll(SIZE)) {
      const text = `${match[2]}${match[3]}`;
      if (OK_SIZE.has(text) || Number(match[2]) === 0) continue;
      const px = match[3] === "px" ? Number(match[2]) : Number(match[2]) * 16;
      const fix = /radius/.test(prop) ? "var(--bv-r-cover) 4px, var(--bv-r-surface) 16px or var(--bv-r-pill)"
        : /font-size|^font$/.test(prop) ? "a type token (var(--bv-fs-body), --bv-fs-helper, --bv-fs-title …)"
          : SPACE[px] ? `var(--bv-space-${SPACE[px]})` : `a spacing step (var(--bv-space-1 … 16)); ${text} is off the 4px scale`;
      found.push({ line, value: text, fix });
    }
  }
  if (MOTION_PROPS.test(prop)) {
    const time = TIME.exec(value)?.[0].replace(/^[^\d.]/, "");
    if (time && !/^0m?s$/.test(time)) found.push({ line, value: time, fix: "var(--bv-dur-quick) 150ms, var(--bv-dur-move) 300ms or var(--bv-dur-breathe)" });
    const easing = EASING.exec(value)?.[0];
    if (easing) found.push({ line, value: easing, fix: "var(--bv-ease)" });
  }
  return found;
}

// ---- CSS ----
export function scanCss(text, { tokenBlocks = false } = {}) {
  const found = [], clean = text.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, " "));
  let line = 1, start = 0, startLine = 1;
  const headers = [], isTokenBlock = header => /^(:root|\.bv-root)$/.test(header) || header.includes("[data-theme");
  for (let i = 0; i <= clean.length; i += 1) {
    const char = clean[i];
    if (char === "\n") line += 1;
    if (char !== "{" && char !== "}" && char !== ";" && i !== clean.length) continue;
    const chunk = clean.slice(start, i), colon = chunk.indexOf(":");
    if (char === "{") headers.push(chunk.trim().replace(/\s+/g, " "));
    if (char !== "{" && colon > 0 && !chunk.trim().startsWith("@")) {
      const property = chunk.slice(0, colon).trim();
      if (/^[-\w]+$/.test(property) && !(tokenBlocks && property.startsWith("--") && isTokenBlock(headers[headers.length - 1] || ""))) {
        const lead = chunk.slice(0, chunk.length - chunk.trimStart().length), lineOf = startLine + (lead.match(/\n/g) || []).length;
        found.push(...checkDeclaration(property, chunk.slice(colon + 1), lineOf));
      }
    }
    if (char === "}") headers.pop();
    start = i + 1; startLine = line;
  }
  return found;
}

// ---- JS: style={{…}} and Tailwind arbitrary values ----
const camelToKebab = key => key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
const NUMBER_PX = /^(margin|padding|gap|rowGap|columnGap|inset|top|right|bottom|left|borderRadius|fontSize|lineHeight)/;

function balanced(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) { if (text[i] === "{") depth += 1; else if (text[i] === "}") { depth -= 1; if (depth === 0) return i; } }
  return -1;
}

export function scanJs(text) {
  const found = [], lineAt = index => text.slice(0, index).split("\n").length;
  for (const match of text.matchAll(/style=\{\{/g)) {
    const open = match.index + "style={".length, close = balanced(text, open);
    if (close < 0) continue;
    const body = text.slice(open + 1, close);
    for (const entry of body.matchAll(/(?:^|[,{\s])([A-Za-z][A-Za-z0-9]*)\s*:\s*([^,\n]+(?:\([^)]*\))?[^,\n]*)/g)) {
      const key = entry[1], value = entry[2].trim(), line = lineAt(open + 1 + entry.index);
      if (/^-?\d+(\.\d+)?$/.test(value) && NUMBER_PX.test(key) && Number(value) > 2) found.push({ line, value: `${key}: ${value}`, fix: "a spacing or type token in a CSS class (a bare number is px)" });
      else found.push(...checkDeclaration(camelToKebab(key), value.replace(/\$\{[^}]*\}/g, "").replace(/^["'`]|["'`]$/g, ""), line));
    }
  }
  for (const match of text.matchAll(/className\s*=\s*(\{[^}]*\}|"[^"]*"|'[^']*')/g)) {
    for (const arbitrary of match[1].matchAll(/(^|[\s"'`{:])((?:[a-z-]+:)*!?-?[a-z]+(?:-[a-z0-9]+)*-\[[^\]\s]+\])/g)) found.push({ line: lineAt(match.index), value: arbitrary[2], fix: "a token class in the stylesheet (Tailwind arbitrary values bypass the design tokens)" });
  }
  return found;
}

// ---- Walk and count ----
function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { if (name !== "node_modules" && name !== "tests") yield* walk(path); } else yield path;
  }
}

export function scanAll(root = ROOT) {
  const result = new Map();
  for (const path of walk(join(root, "src"))) {
    const rel = posix(relative(root, path));
    let list = null;
    if (/\.css$/.test(path) && rel.startsWith("src/styles/") && !rel.endsWith("/tokens.css")) list = scanCss(readFileSync(path, "utf8"), { tokenBlocks: rel.endsWith("/bookvane.css") });
    else if (/\.(js|jsx)$/.test(path) && !/\.(spec|test)\./.test(path)) list = scanJs(readFileSync(path, "utf8"));
    if (list?.length) result.set(rel, list);
  }
  return result;
}

// ---- Debt ----
const readJson = text => { const data = JSON.parse(text); if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("design-debt.json must be an object of file: count"); return data; };

// The base branch's debt file. Only a file that truly does not exist on the base (the PR that adds it) may fall back to the branch's own;
// any other failure (no such branch ref, an unreadable or invalid file) fails the check.
function baseDebt(baseRef) {
  if (!baseRef) return null;
  const git = args => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try { git(["rev-parse", "--verify", "--quiet", `origin/${baseRef}^{commit}`]); } catch { throw new Error(`cannot read origin/${baseRef}: fetch the base branch first`); }
  try { git(["cat-file", "-e", `origin/${baseRef}:frontend/${DEBT_FILE}`]); } catch { return null; }
  return readJson(git(["show", `origin/${baseRef}:frontend/${DEBT_FILE}`]));
}

export function compare({ counts, head, base }) {
  const problems = [], allowed = base ?? head;
  if (base) for (const [file, count] of Object.entries(head)) {
    if (!(file in base)) problems.push(`${DEBT_FILE} gained a key (${file}); the debt file can only shrink`);
    else if (count > base[file]) problems.push(`${DEBT_FILE} raised ${file} from ${base[file]} to ${count}; the debt file can only shrink`);
  }
  for (const [file, count] of Object.entries(counts)) {
    const limit = allowed[file] ?? 0;
    if (count > limit) problems.push(`${file}: ${count} violation${count === 1 ? "" : "s"}, allowed ${limit}${file in allowed ? "" : " (a new file, or a file already at 0, may have none)"}`);
  }
  return problems;
}

function main() {
  const args = process.argv.slice(2), scan = scanAll();
  const counts = Object.fromEntries([...scan].map(([file, list]) => [file, list.length]).sort(([a], [b]) => a.localeCompare(b)));
  const debtPath = join(ROOT, DEBT_FILE);
  if (args.includes("--write-debt")) {
    const previous = existsSync(debtPath) ? readJson(readFileSync(debtPath, "utf8")) : {};
    if (!args.includes("--init")) for (const [file, count] of Object.entries(counts)) if (!(file in previous) || count > previous[file]) { console.error(`${file} is not on the debt list at ${count}; use --init to start the list`); process.exit(1); }
    writeFileSync(debtPath, `${JSON.stringify(counts, null, 2)}\n`);
    console.log(`Wrote ${DEBT_FILE}: ${Object.keys(counts).length} files, ${Object.values(counts).reduce((sum, count) => sum + count, 0)} violations.`);
    return;
  }
  const head = existsSync(debtPath) ? readJson(readFileSync(debtPath, "utf8")) : {};
  const baseRef = process.env.BASE_REF || (args.find(arg => arg.startsWith("--base="))?.slice(7)) || "";
  let base;
  try { base = baseDebt(baseRef); } catch (error) { console.error(`lint:design: ${error.message}`); process.exit(1); }
  const problems = compare({ counts, head, base });
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  console.log(`lint:design: ${Object.keys(counts).length} files with ${total} violations on the debt list${base ? ` (compared with ${baseRef})` : baseRef ? ` (no ${DEBT_FILE} on ${baseRef}; compared with this branch)` : ""}.`);
  if (problems.length) {
    console.error("\nDesign values check failed:");
    for (const problem of problems) console.error(`  - ${problem}`);
    const allowed = base ?? head;
    for (const [file, list] of scan) if (list.length > (allowed[file] ?? 0)) {
      console.error(`\n${file}`);
      for (const item of list.slice(0, 40)) console.error(`  ${file}:${item.line}  ${item.value}  → use ${item.fix}`);
      if (list.length > 40) console.error(`  … and ${list.length - 40} more`);
    }
    process.exit(1);
  }
  const lower = Object.entries(head).filter(([file, count]) => (counts[file] ?? 0) < count);
  if (lower.length) console.log(`These files are under their allowance; lower them with \`npm run lint:design -- --write-debt\`: ${lower.map(([file, count]) => `${file} (${count} → ${counts[file] ?? 0})`).join(", ")}`);
}

if (process.argv[1] && posix(process.argv[1]).endsWith("check-design-values.mjs")) main();
