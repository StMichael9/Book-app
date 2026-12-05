// The cover colour a page may tint with (refresh C and G). Only a plain "#rrggbb" with real colour in it: in OKLCH, chroma of at least
// 0.04 and lightness between 0.12 and 0.92. A near-white, near-black or grey colour (often a cover's background, not its art) would
// give an invisible band in light mode and a flat grey one in dark, so it is ignored. So are null and "" (the backend's "none").
const MIN_CHROMA = 0.04, MIN_LIGHTNESS = 0.12, MAX_LIGHTNESS = 0.92;

const linear = value => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };

// sRGB to OKLab (Björn Ottosson's matrices); returns [L, C].
export function oklch(hex) {
  const [r, g, b] = [1, 3, 5].map(index => linear(parseInt(hex.slice(index, index + 2), 16)));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  return [L, Math.hypot(A, B)];
}

export function usableTint(color) {
  if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) return null;
  const [lightness, chroma] = oklch(color);
  return chroma >= MIN_CHROMA && lightness >= MIN_LIGHTNESS && lightness <= MAX_LIGHTNESS ? color : null;
}
