// Copies the web app (which lives at the repo root for GitHub Pages) into www/ for the Android build.
import { cpSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
const out = 'www';
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const f of ['index.html', 'manifest.webmanifest', 'css', 'js', 'data', 'icons', 'vendor']) cpSync(f, `${out}/${f}`, { recursive: true });
// Build number, used by the app to tell whether a newer Android version is out.
writeFileSync(`${out}/build.json`, JSON.stringify({ build: Number(process.env.BUILD_NUMBER || 0) }));
console.log('www ready');
