import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { theme } from './theme.ts';
// Assets stay as files: the page's security policy does not allow inline data.
// VITE_SNAPSHOT=1 builds the public copy, which reads recorded answers instead of asking a server (src/snapshot.ts). Without it that code is left out.
export default defineConfig({ plugins: [theme(), react()], define: { __SNAPSHOT__: JSON.stringify(process.env.VITE_SNAPSHOT === '1') }, build: { outDir: fileURLToPath(new URL('../../dist/web', import.meta.url)), emptyOutDir: true, assetsInlineLimit: 0, modulePreload: { polyfill: false } } });
