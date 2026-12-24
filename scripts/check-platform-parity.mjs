import { existsSync, readFileSync } from 'node:fs';

const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
const build = readFileSync('scripts/build-web.mjs', 'utf8');
const required = ['src/main.js', 'src/library.js', 'src/catalog.js', 'engine/src/engine.js'];
const errors = [];

if (config.build?.frontendDist !== '../dist') errors.push('desktop must package ../dist');
if (!config.build?.beforeBuildCommand?.includes('scripts/build-web.mjs')) {
  errors.push('desktop must build web assets from scripts/build-web.mjs');
}
for (const dir of ['src', 'engine/src']) {
  if (!build.includes(`'${dir}'`)) errors.push(`web build must copy ${dir}`);
}
for (const file of required) {
  if (!existsSync(file)) errors.push(`shared source missing: ${file}`);
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log('Web and desktop use same editor, engine, and library sources.');
