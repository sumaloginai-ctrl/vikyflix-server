import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    // Syntax is lowered for Chromium 63 and newer. Vite's default target is
    // "widely available" as of 2023 (Chromium ~107): a TV or TV box that kept
    // its factory WebView failed to PARSE the bundle — a blank app, not a
    // degraded one. Lowering only rewrites syntax (?. ?? ??= …); the app does
    // not call any runtime API newer than this (checked with the compatibility
    // scan in the audit report). ES modules and import() need Chromium 61+,
    // which is also Capacitor's floor.
    target: ['chrome63'],
  },
})
