import { defineConfig } from 'wxt';
import preact from '@preact/preset-vite';
import { OPTIONAL_ORIGINS } from './src/shared/origins';

// Fixed public key: keeps the unpacked extension's ID (and so the Google
// login redirect URL https://gkloajilaammopeaabmkoldbbokaboej.chromiumapp.org/)
// stable across machines and reloads.
const MANIFEST_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtnPb+v3rglJYm164fc7YbdMZLju8tOPxMW/TXNBNcinBjVFa4KcUDh2F98r7XygFimdZoOo2np563ueyJQoZdF6/0xTTMkxCfoycj2UGvYmDf2Qf7afHwACDWiMKKF1Zs0/jJ917IaAWZMl7PFo9CsROpeUGyA2EOBLfEtHK9Y41exDWbPRGjrUHi/GdJF5zTkm/MZ/o5K3sreI9x/3Tp6jsxuWnGtohwSnABhlv8VusQDGYwR5JECobv3KB643M4lDIYUxPW21nL4J1KH0DOpe0Zsiu94ZdOUtyaJ2zIUysFI0oTpnLAYVh+Y6dD/09xYXySdarNqFgNdUgLqgzrQIDAQAB';

export default defineConfig({
  srcDir: '.',
  entrypointsDir: 'entrypoints',
  outDir: 'dist',
  vite: () => ({
    plugins: [preact()],
  }),
  manifest: {
    name: 'Rapporter',
    description:
      "Rapportive-style contact cards for the people in your Gmail threads, in Chrome's side panel. Everything stays in your browser.",
    key: MANIFEST_KEY,
    minimum_chrome_version: '116',
    permissions: ['sidePanel', 'storage', 'unlimitedStorage', 'identity', 'scripting'],
    host_permissions: ['https://mail.google.com/*', 'https://gmail.googleapis.com/*'],
    optional_host_permissions: OPTIONAL_ORIGINS,
    action: { default_title: 'Open Rapporter' },
  },
  hooks: {
    // The LinkedIn reader is registered at runtime, only while capture is on.
    // WXT would otherwise make linkedin.com a required host permission.
    'build:manifestGenerated': (_wxt, manifest) => {
      const required = new Set(['https://mail.google.com/*', 'https://gmail.googleapis.com/*']);
      manifest.host_permissions = (manifest.host_permissions ?? []).filter((p: string) => required.has(p));
      // No window-wide panel: each tab gets its own (see src/shared/panel.ts).
      delete manifest.side_panel;
    },
  },
});
