import { fileURLToPath } from 'node:url';
import type { UserConfig } from 'vite';

// Dev menu uses the static demo entries. Production is served by the Windows gateway.
export default {
  appType: 'mpa',
  root: fileURLToPath(new URL('./src', import.meta.url)),
} satisfies UserConfig;
