import { defineConfig } from '@playwright/test'

// Pruebas de interfaz con API simulada: no insertan cuentas ni citas en la BD.
export default defineConfig({
  testDir: './e2e',
  testMatch: 'presentacion-centros-citas.spec.mjs',
  workers: 1,
  timeout: 30000,
  use: {
    baseURL: 'http://127.0.0.1:8081',
    launchOptions: {
      executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
      args: ['--no-sandbox'],
    },
  },
  outputDir: process.env.PUNTOAX_PRESENTACION_OUTPUT || '/tmp/puntoax-presentacion-browser',
})
