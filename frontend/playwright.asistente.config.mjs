import { defineConfig } from '@playwright/test'
import agenda from './playwright.agenda.config.mjs'

export default defineConfig(agenda, {
  testMatch: 'asistente.spec.mjs',
  outputDir: process.env.PUNTOAX_ASISTENTE_OUTPUT || '/tmp/opencode/puntoax-asistente-browser',
})
