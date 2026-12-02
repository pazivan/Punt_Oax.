import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  testMatch: 'agenda-periodos.spec.mjs',
  workers: 1,
  timeout: 30000,
  use: {
    baseURL: 'http://127.0.0.1:5179',
    launchOptions: {
      executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
      args: ['--no-sandbox'],
    },
  },
  outputDir: process.env.PUNTOAX_AGENDA_OUTPUT || '/tmp/puntoax-agenda-periodos',
})
