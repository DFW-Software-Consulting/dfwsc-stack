// Copied into the user's stable launcher with this one value replaced by setup.
// Keep this file independent of the downloaded stack and its modules.
// It runs the active version's CLI; client wrappers call it only for the pre-launch update step.
import { readFileSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const settings = /* DFWSC_SETTINGS */ null;

if (settings) {
  const args = process.argv.slice(2);
  // Launchers from 0.3.0 call `launch`: the CLI hands the client the user's own value back.
  if (args[0] === 'launch') process.env.DFWSC_LAUNCH_USER_UPDATE_HOME = JSON.stringify(process.env.DFWSC_UPDATE_HOME ?? null);
  process.env.DFWSC_UPDATE_HOME = settings.home;
  let loaded = false;
  try {
    const current = JSON.parse(readFileSync(`${settings.home}/current.json`, 'utf8'));
    const entry = `${current.directory}/bin/dfwsc-stack.mjs`;
    statSync(entry);
    await import(pathToFileURL(entry).href);
    loaded = true;
  } catch { /* reported below */ }
  if (!loaded) {
    console.error('[dfwsc-stack] The active stack version cannot run. From your dfwsc-stack checkout, run: '
      + 'node bin/dfwsc-stack.mjs setup-launchers');
    process.exitCode = 1;
  } else if (args[0] === 'prelaunch' && process.exitCode) {
    console.error('[dfwsc-stack] The update step failed. Run: dfwsc-stack update');
  }
}
