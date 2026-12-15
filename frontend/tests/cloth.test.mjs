import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { AVATAR_COLOURS, JACKET_COLOURS, avatarHex, avatarInk } from "../src/components/profile/avatarColours.js";
import { AVATAR_ICONS } from "../src/components/profile/avatarData.js";
import { clothFor } from "../src/components/profile/shelfData.js";

// Native Node test: no browser. Run with: node --test tests/cloth.test.mjs
const tokens = readFileSync(new URL("../src/styles/ui-v2/tokens.css", import.meta.url), "utf8");
const tokenFor = key => ({ ink: "ink-blue" }[key] || key);

test("the picker has 16 icons and 10 colours, the new ones after the old", () => {
  assert.equal(AVATAR_ICONS.length, 16);
  assert.deepEqual(AVATAR_ICONS.slice(12).map(([key]) => key), ["dog", "rabbit", "hourglass", "telescope"]);
  assert.deepEqual(AVATAR_COLOURS.slice(6).map(([key]) => key), ["oxblood", "navy", "teal", "dove"]);
});

test("every avatar colour matches its --bv-cloth token", () => {
  for (const [key, , hex] of AVATAR_COLOURS) assert.match(tokens, new RegExp(`--bv-cloth-${tokenFor(key)}:\\s*${hex}`, "i"), key);
});

test("book jackets and spines keep the original six cloths, and the same cloth for the same book", () => {
  assert.deepEqual(JACKET_COLOURS.map(([key]) => key), ["green", "rust", "ink", "mustard", "plum", "sage"]);
  const six = new Set(JACKET_COLOURS.map(([, , hex]) => hex));
  for (let id = 0; id < 200; id++) assert.ok(six.has(clothFor("book", id)));
  assert.equal(clothFor("book", 7), clothFor("book", 7));
});

test("an unknown avatar colour or icon from the API falls back to the default and never throws", () => {
  assert.equal(avatarHex("chartreuse"), "#28513f");
  assert.equal(avatarHex(undefined), "#28513f");
  assert.equal(avatarHex(null), "#28513f");
  assert.ok(avatarInk(avatarHex("chartreuse")));
  assert.equal(AVATAR_ICONS.find(([key]) => key === "dragon")?.[2], undefined);
});

test("the weave is written once as a token and applied by one rule", () => {
  const found = [];
  const walk = dir => { for (const name of readdirSync(dir)) { const path = join(dir, name); if (statSync(path).isDirectory()) walk(path); else if (/\.(css|jsx?)$/.test(name)) { const count = (readFileSync(path, "utf8").match(/--bv-weave/g) || []).length; if (count) found.push([name, count]); } } };
  walk(new URL("../src", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  assert.deepEqual(found, [["tokens.css", 2]]);
});
