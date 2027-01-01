import { GlobalFonts } from '@napi-rs/canvas';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
const require = createRequire(import.meta.url);
const SET: [string, string, number[]][] = [['poppins', 'Poppins', [400, 600, 700]], ['playfair-display', 'Playfair Display', [400, 600, 700]], ['oswald', 'Oswald', [400, 600, 700]], ['nunito', 'Nunito', [400, 600, 700]], ['lora', 'Lora', [400, 600, 700]], ['bebas-neue', 'Bebas Neue', [400]]];
let done = false;
/** The same font files the browser uses, so text is measured and wrapped identically. */
export function loadFonts() {
  if (done) return; done = true;
  for (const [pkg, name, weights] of SET) {
    const dir = join(dirname(require.resolve(`@fontsource/${pkg}/package.json`)), 'files');
    for (const w of weights) for (const sub of ['latin', 'latin-ext', 'cyrillic', 'vietnamese']) { const f = join(dir, `${pkg}-${sub}-${w}-normal.woff2`); if (existsSync(f)) GlobalFonts.registerFromPath(f, name); }
  }
  for (const d of ['/usr/share/fonts', '/usr/local/share/fonts']) if (existsSync(d)) GlobalFonts.loadFontsFromDir(d); // Noto for other scripts, when installed
}
