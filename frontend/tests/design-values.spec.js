import { test, expect } from "@playwright/test";
import { checkDeclaration, compare, scanAll, scanCss, scanJs } from "../scripts/check-design-values.mjs";

// The design-values check (npm run lint:design): what counts as a violation, and how the debt file can only shrink.
const values = css => scanCss(css).map(item => item.value);

test("tokens, 0, 1px and 2px, percentages and calc built from tokens are allowed", () => {
  expect(values(".a { padding: 0 var(--bv-space-4); margin: 0; gap: calc(var(--bv-space-2) + 1px); border: 1px solid var(--bv-line); outline-offset: 2px; border-radius: 50%; color: var(--bv-green); background: transparent; transition: opacity var(--bv-dur-quick) var(--bv-ease); letter-spacing: -0.01em; font: 400 var(--bv-fs-body)/1.5 var(--bv-body); }")).toEqual([]);
  // Custom properties may hold literals only in tokens.css and the token blocks of bookvane.css.
  expect(scanCss(":root { --bv-x: #fff; --bv-y: 13px; } .bv-root[data-theme=\"dark\"] { --bv-paper: #16130f; }", { tokenBlocks: true })).toEqual([]);
  expect(values(".a { --bv-jacket-bg: var(--bv-soft); --bv-book-tint: var(--tint); }")).toEqual([]);
});

test("raw colours, off-token sizes, durations and easings are violations, with the token to use", () => {
  expect(values(".a { color: #fff; background: rgb(1, 2, 3); border-color: tomato; padding: 13px; margin: -4px; gap: 1.5rem; border-radius: 14px; font-size: 1.1rem; line-height: 20px; top: 10px; transition: all 200ms ease-out; animation: x 1s linear infinite; }"))
    .toEqual(["#fff", "rgb(", "tomato", "13px", "4px", "1.5rem", "14px", "1.1rem", "20px", "10px", "200ms", "ease-out", "1s", "linear"]);
  expect(checkDeclaration("padding", "16px", 1)[0].fix).toContain("--bv-space-4");
  expect(checkDeclaration("transition", "opacity 150ms", 1)[0].fix).toContain("--bv-dur-quick");
  expect(checkDeclaration("padding", "10px", 1)[0].fix).toContain("off the 4px scale");
});

test("a custom property outside the token blocks cannot hide a raw value", () => {
  expect(values(".a { --my-gap: 13px; --card-bg: #fff; --fade-time: 200ms; --pad: 1.5rem; --spin-ease: ease-in; --avatar-size: 68px; --mystery: 13px; }")).toEqual(["13px", "#fff", "200ms", "1.5rem", "ease-in", "13px"]);
  expect(values(":root { --my-gap: 13px; }")).toEqual(["13px"]);
  expect(scanCss(".a { --my-gap: 13px; }", { tokenBlocks: true }).map(item => item.value)).toEqual(["13px"]);
});

test("inline styles and Tailwind arbitrary values count; dynamic values and custom properties do not", () => {
  expect(scanJs('<div style={{ padding: 12, color: "#fff", transition: "opacity 200ms ease", width: 40 }} />').map(item => item.value)).toEqual(["padding: 12", "#fff", "200ms", "ease"]);
  expect(scanJs('<div style={{ "--bv-avatar-bg": background, width: `${percent}%` }} />')).toEqual([]);
  expect(scanJs('<p className="p-[13px] text-[#fff] md:rounded-[14px] duration-[250ms] flex gap-4" />').map(item => item.value)).toEqual(["p-[13px]", "text-[#fff]", "md:rounded-[14px]", "duration-[250ms]"]);
  expect(scanJs('<p className="flex gap-4 p-2" />')).toEqual([]);
});

test("the debt file can only shrink: counts, new keys and new files are checked against the base", () => {
  const base = { "a.css": 5, "b.css": 2 };
  expect(compare({ counts: { "a.css": 5, "b.css": 1 }, head: { "a.css": 5, "b.css": 2 }, base })).toEqual([]);
  expect(compare({ counts: { "a.css": 6 }, head: { "a.css": 5, "b.css": 2 }, base })).toHaveLength(1);
  expect(compare({ counts: { "a.css": 5 }, head: { "a.css": 9, "b.css": 2 }, base })[0]).toContain("raised a.css from 5 to 9");
  expect(compare({ counts: { "a.css": 5 }, head: { "a.css": 5, "c.css": 3 }, base })[0]).toContain("gained a key");
  expect(compare({ counts: { "new.css": 1 }, head: { "a.css": 5 }, base })[0]).toContain("new.css: 1 violation");
  // No base file (a push run, or the PR that adds the file): the branch's own file is the allowance.
  expect(compare({ counts: { "a.css": 5 }, head: { "a.css": 5 }, base: null })).toEqual([]);
  expect(compare({ counts: { "a.css": 6 }, head: { "a.css": 5 }, base: null })).toHaveLength(1);
});

test("the blocks, the shapes and the gallery components have no design-value violations", () => {
  const scan = scanAll();
  expect([...scan.keys()].filter(file => /blocks\.css|shapes\.css|components\/blocks\//.test(file))).toEqual([]);
});
