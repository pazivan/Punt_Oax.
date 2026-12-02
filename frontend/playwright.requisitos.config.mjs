import { defineConfig } from '@playwright/test'
import agenda from './playwright.agenda.config.mjs'

export default defineConfig(agenda, {
  testMatch: 'requisitos-clinica.spec.mjs',
  outputDir: process.env.PUNTOAX_REQUISITOS_OUTPUT || '/tmp/puntoax-requisitos-clinica',
})
