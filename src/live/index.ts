// Live view: share a read-only, real-time view of the drawing with a link (peer to peer).

import type { App } from '../app/app';
import type { Shell } from '../ui/shell';
import { installLiveHost } from './host';
import './live.css';

export function registerLive(app: App, shell: Shell) {
  installLiveHost(app, shell);
}
