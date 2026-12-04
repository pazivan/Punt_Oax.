import { test as base, expect } from '@playwright/test'

// Las recargas deliberadas de las regresiones aceptan únicamente el aviso nativo
// de beforeunload. Los diálogos de PuntOax se siguen comprobando en el DOM.
const test = base.extend({
  page: async ({ page }, use) => {
    page.on('dialog', async dialogo => {
      if (dialogo.type() === 'beforeunload') await dialogo.accept()
      else {
        await dialogo.dismiss()
        throw new Error(`Diálogo nativo inesperado: ${dialogo.type()}`)
      }
    })
    await use(page)
  },
})

export { test, expect }
