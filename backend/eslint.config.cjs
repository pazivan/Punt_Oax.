const js = require('@eslint/js');
const globals = require('globals');

module.exports = [{
  // Autenticación, agenda y política de revisión de clínicas.
  files: ['googleAuth.js', 'tests/google-*.cjs', 'agendaClinica.js', 'generadorCupos.js',
    'asistente*.js', 'geminiProveedor.js', 'scripts/verificar-modelos-gemini.js', 'scripts/probar-asistente-seis.js', 'tests/asistente*.cjs',
    'comparacionFicha.js', 'datosClinica.js', 'enlacesInformacion.js', 'adminClinicas.js',
    'tests/generador-cupos*.cjs', 'tests/requisitos-*.cjs', 'tests/revision-clinica*.cjs', 'eslint.config.cjs'],
  ...js.configs.recommended,
  languageOptions: { sourceType: 'commonjs', globals: { ...globals.node, ...globals.es2025 } },
}];
