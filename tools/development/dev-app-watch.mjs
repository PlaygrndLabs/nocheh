// Run the app and rebuild generated assets inside its existing Compose service. The app starts after the first
// finished build, restarts after each later one, and starts again if it exits on its own (dev-node-run.mjs).
import {readdir, stat, writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {DevProcess} from './dev-node-run.mjs';

// Not test/: a build compiles it with src/, but no running service loads it, so a pull that changes only tests restarts
// nothing. The next build, or a test run's own build, takes those changes.
const inputs = ['src', 'dashboard', 'tools/build/build.mjs',
  'tools/build/build-dashboard.mjs', 'tsconfig.json', 'tsconfig.dashboard.json'];
const excluded = new Set(['dist', '__pycache__', 'node_modules']);
let stopping = false;
const app = new DevProcess(['dist/src/main.js'], {name: 'Development app'});

async function snapshot() {
  const files = [];
  async function visit(path) {
    const info = await stat(path);
    if (info.isDirectory()) {
      for (const entry of await readdir(path, {withFileTypes: true})) {
        if (!excluded.has(entry.name) && !entry.name.startsWith('.'))
          await visit(`${path}/${entry.name}`);
      }
    } else if (info.isFile()) {
      files.push(`${path}:${info.size}:${info.mtimeMs}`);
    }
  }
  for (const path of inputs) await visit(path);
  return files.sort().join('\n');
}

function build() {
  return new Promise(resolve => {
    const child = spawn('npm', ['run', 'build'], {
      env: {...process.env, NOCHEH_DEV_BUILD: '1'}, stdio: 'inherit',
    });
    child.on('error', error => { console.error(error); resolve(false); });
    child.on('exit', code => resolve(code === 0));
  });
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  stopping = true;
  void app.stop();
});
let previous = '';
while (!stopping) {
  try {
    const current = await snapshot();
    if (current !== previous) {
      previous = current;
      if (await build()) {
        // The old app stops before the ready marker appears: the database sets up the stores for the new build on that
        // marker, and no app reads while it does. The new app waits for that setup to finish (src/stores/dev-schema.ts).
        await app.restart(async () => {
          const revision = `${Date.now()}\n`;
          await writeFile('dashboard/dist/.dev-revision', revision);
          await writeFile('dist/.dev-ready', revision);
          console.log(`Development assets ready: ${revision.trim()}`);
        });
      } else console.error('Development build failed; the app keeps running the last finished build.');
    }
  } catch (error) { console.error('Development source scan failed:', error); }
  await new Promise(resolve => setTimeout(resolve, 750));
}
