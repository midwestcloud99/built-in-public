// The dark theme is derived, not written: every colour in the portal's CSS gets a dark partner when the page is built,
// so a new rule follows the theme without anyone choosing a second colour. A rule that already says light-dark() is left alone.
import type { Plugin } from 'vite';

/** Rules that look the same in both themes: the top bar and the story strip are dark in each. */
const FIXED = /(^|[\s,>])(header|\.strip|\.brand|\.tenant|\.data-note|\.story-n|\.in-pill|\.theme-toggle|\.view-as)\b/;
const hsl = (hex: string) => {
  const h = hex.length < 6 ? [...hex.slice(0, 3)].map(c => c + c).join('') : hex.slice(0, 6), [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min, s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  const hue = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [hue * 60, s, l] as const;
};
/** The same hue, with lightness turned over: white becomes a dark panel, ink becomes near white. Greys take a little blue. */
export const dark = (hex: string) => {
  const [h, s, l] = hsl(hex.replace('#', '')), grey = s < 0.08;
  return `hsl(${Math.round(grey ? 215 : h)} ${Math.round((grey ? 0.16 : Math.min(s, 0.7)) * 100)}% ${Math.round((0.15 + (1 - l) * 0.77) * 100)}%)`;
};
export const themed = (css: string) => css.replace(/([^{}]*)\{([^{}]*)\}/g, (rule, selector: string, body: string) => FIXED.test(selector) ? rule
  : `${selector}{${body.split(';').map(d => /^\s*--bar\s*:/.test(d) || d.includes('light-dark(') ? d : d.replace(/#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g, c => `light-dark(${c},${dark(c)})`)).join(';')}}`);
export const theme = (): Plugin => ({ name: 'derived-dark-theme', enforce: 'pre', transform(code, id) { return /\.css(\?|$)/.test(id) && !id.includes('node_modules') ? { code: themed(code), map: null } : null; } });
