import type { App } from '../app/app';
import type { Shell } from '../ui/shell';
import { registerPidLibrary } from './library';
import { registerPidSmart } from './smart';

/** P&ID symbol library, smart P&ID tools and reports. */
export async function registerPid(app: App, shell: Shell) {
  await registerPidLibrary(app, shell);
  await registerPidSmart(app, shell);
}
