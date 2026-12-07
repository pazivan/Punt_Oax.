const js = require('@eslint/js');
const globals = require('globals');

module.exports = [{
  // Autenticación, agenda y política de revisión de clínicas.
  files: ['correosCancelacion.js', 'adminAdministradores.js', 'auth.js', 'tests/admin-administradores.test.cjs', 'googleAuth.js', 'tests/google-*.cjs', 'agendaClinica.js', 'generadorCupos.js', 'cuposAgenda.js', 'estadosAtencion.js', 'tests/estados-*.cjs',
    'asistente*.js', 'geminiProveedor.js', 'scripts/verificar-modelos-gemini.js', 'tests/asistente*.cjs',
    'comparacionFicha.js', 'datosClinica.js', 'enlacesInformacion.js', 'adminClinicas.js', 'gestionCuentasAdmin.js', 'auditoriaAdmin.js', 'eliminarClinica.js', 'adminUsuarios.js', 'correo.js', 'notificaciones.js', 'tests/notificaciones*.cjs', 'tests/salida-*.cjs',
    'tests/generador-cupos*.cjs', 'tests/resumen-*.cjs', 'tests/operaciones-*.cjs', 'tests/fixtures/*.cjs', 'tests/requisitos-*.cjs', 'tests/revision-clinica*.cjs', 'eslint.config.cjs',
    'citas.js', 'horarios.js', 'citasClinica.js', 'cancelacionesClinica.js', 'cercaniaPostgis.js', 'adminSupervision.js',
    'validacionesCitas.js', 'servidor.js', 'presupuestoAgenda.js', 'scripts/migrador.js', 'scripts/deshabilitar-cupos-nocturnos.js',
    'tests/correcciones-auditoria.integracion.cjs', 'tests/instalacion.integracion.cjs', 'tests/catalogo-ile.integracion.cjs',
    'tests/qa-api.integracion.cjs', 'tests/citas.test.cjs'],
  ...js.configs.recommended,
  languageOptions: { sourceType: 'commonjs', globals: { ...globals.node, ...globals.es2025 } },
  rules: { ...js.configs.recommended.rules, 'no-unused-vars': ['error', { argsIgnorePattern: '^_' }] },
}];
