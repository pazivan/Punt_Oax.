const fs = require("fs");
const path = require("path");
const { createHash } = require("node:crypto");
const pool = require("../db");

const MIGRATIONS_DIR = path.resolve(__dirname, "../../db/migrations");

async function asegurarTablaMigraciones(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(50) PRIMARY KEY,
      nombre VARCHAR(255) NOT NULL,
      aplicada_en TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS schema_migrations_decisiones (
      version VARCHAR(50) PRIMARY KEY,
      nombre VARCHAR(255) NOT NULL,
      sha256 CHAR(64) NOT NULL,
      decision TEXT NOT NULL CHECK (decision = 'no_aplicable'),
      motivo TEXT NOT NULL,
      registrada_en TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
    );
  `);
}

async function obtenerMigracionesAplicadas(client) {
  const { rows } = await client.query(`
    SELECT version, nombre, aplicada_en
    FROM schema_migrations
    ORDER BY version ASC;
  `);
  return rows;
}

function obtenerArchivosMigracion(directorio = MIGRATIONS_DIR) {
  if (!fs.existsSync(directorio)) {
    throw new Error(`El directorio de migraciones no existe: ${directorio}`);
  }

  const archivos = fs.readdirSync(directorio);
  const upFiles = archivos
    .filter((f) => f.endsWith(".up.sql"))
    .sort();

  const versiones = new Set();
  return upFiles.map((upFile) => {
    const version = upFile.split("_")[0];
    if (!/^\d{3}$/.test(version) || versiones.has(version)) {
      throw new Error(`Prefijo de migración inválido o duplicado: ${version}. Coordina la numeración antes de migrar.`);
    }
    versiones.add(version);
    const baseName = upFile.replace(".up.sql", "");
    const downFile = `${baseName}.down.sql`;
    return {
      version,
      nombre: baseName,
      upPath: path.join(directorio, upFile),
      downPath: path.join(directorio, downFile),
      hasDown: fs.existsSync(path.join(directorio, downFile)),
    };
  });
}

async function migrarUp() {
  const client = await pool.connect();
  try {
    await asegurarTablaMigraciones(client);
    const aplicadas = await obtenerMigracionesAplicadas(client);
    const versionesAplicadas = new Set(aplicadas.map((m) => m.version));
    const disponibles = obtenerArchivosMigracion();
    const { rows: decisiones } = await client.query("SELECT * FROM schema_migrations_decisiones");
    const hash = mig => createHash("sha256").update(fs.readFileSync(mig.upPath)).digest("hex");
    for (const aplicada of aplicadas) {
      const archivo = disponibles.find(m => m.version === aplicada.version);
      if (archivo && aplicada.nombre.replace(/\.up\.sql$/, "") !== archivo.nombre) {
        throw new Error(`La versión ${aplicada.version} registrada como ${aplicada.nombre} no corresponde a ${archivo.nombre}.`);
      }
    }
    for (const decision of decisiones) {
      const archivo = disponibles.find(m => m.version === decision.version);
      if (decision.version !== '017' || !archivo || archivo.nombre !== decision.nombre ||
          hash(archivo) !== decision.sha256 || versionesAplicadas.has(decision.version)) {
        throw new Error(`Decisión de instalación incompatible para ${decision.version}; requiere revisión manual.`);
      }
    }
    const modo = process.env.PUNTOAX_INSTALACION;
    if (modo && !['oficial', 'demo'].includes(modo)) throw new Error('PUNTOAX_INSTALACION debe ser oficial o demo.');
    if (modo === 'demo' && decisiones.length) throw new Error('La 017 ya fue declarada no aplicable; no se habilita demo automáticamente.');
    if (!versionesAplicadas.has('017') && !decisiones.length && !modo) {
      throw new Error('Decide explícitamente PUNTOAX_INSTALACION=oficial (sin contactos demo) o demo (exige catálogo completo). No se omitió la 017.');
    }
    for (const decision of decisiones) console.log(`[NO APLICABLE] ${decision.version}: ${decision.motivo}`);

    // Los datos demo incluyen contraseñas públicas: nunca sembrarlos por defecto.
    const pendientes = disponibles.filter((m) =>
      !versionesAplicadas.has(m.version) && !decisiones.some(d => d.version === m.version) &&
      (m.version !== '002' || (process.env.ALLOW_DEMO_SEEDS === '1' && process.env.NODE_ENV !== 'production'))
    );

    if (pendientes.length === 0) {
      console.log("✓ La base de datos ya está al día. No hay migraciones pendientes.");
      return;
    }

    console.log(`Ejecutando ${pendientes.length} migración(es) pendiente(s)...`);

    for (const mig of pendientes) {
      console.log(`\n→ Aplicando: ${mig.nombre}...`);
      const sql = fs.readFileSync(mig.upPath, "utf8");

      await client.query("BEGIN");
      try {
        if (mig.version === '017' && modo === 'oficial') {
          const motivo = 'Instalación oficial sin contactos de demostración; no se modifica el catálogo ni se considera aplicada la SQL 017.';
          await client.query(`INSERT INTO schema_migrations_decisiones(version,nombre,sha256,decision,motivo)
            VALUES($1,$2,$3,'no_aplicable',$4)`, [mig.version, mig.nombre, hash(mig), motivo]);
          await client.query("COMMIT");
          console.log(`[NO APLICABLE] ${mig.version}: ${motivo}`);
          continue;
        }
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations (version, nombre) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING",
          [mig.version, mig.nombre]
        );
        await client.query("COMMIT");
        console.log(`✓ Éxito: ${mig.nombre} aplicada correctamente.`);
      } catch (err) {
        await client.query("ROLLBACK");
        console.error(`✗ Error al aplicar ${mig.nombre}:`, err.message);
        throw err;
      }
    }

    console.log("\n✓ Todas las migraciones fueron ejecutadas exitosamente.");
  } finally {
    client.release();
  }
}

async function migrarDown() {
  const client = await pool.connect();
  try {
    await asegurarTablaMigraciones(client);
    const aplicadas = await obtenerMigracionesAplicadas(client);

    if (aplicadas.length === 0) {
      console.log("No hay migraciones aplicadas para revertir.");
      return;
    }

    const ultima = aplicadas[aplicadas.length - 1];
    const disponibles = obtenerArchivosMigracion();
    const info = disponibles.find((m) => m.version === ultima.version);
    if (info && ultima.nombre.replace(/\.up\.sql$/, "") !== info.nombre) {
      throw new Error(`La versión ${ultima.version} tiene otro nombre registrado; no se puede revertir este archivo.`);
    }

    if (!info || !info.hasDown) {
      throw new Error(`No se encontró el archivo .down.sql para la versión ${ultima.version} (${ultima.nombre})`);
    }

    console.log(`\n← Revirtiendo: ${ultima.nombre}...`);
    const sql = fs.readFileSync(info.downPath, "utf8");

    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("DELETE FROM schema_migrations WHERE version = $1", [ultima.version]);
      await client.query("COMMIT");
      console.log(`✓ Éxito: ${ultima.nombre} revertida correctamente.`);
    } catch (err) {
      await client.query("ROLLBACK");
      console.error(`✗ Error al revertir ${ultima.nombre}:`, err.message);
      throw err;
    }
  } finally {
    client.release();
  }
}

async function mostrarEstado() {
  const client = await pool.connect();
  try {
    await asegurarTablaMigraciones(client);
    const aplicadas = await obtenerMigracionesAplicadas(client);
    const mapaAplicadas = new Map(aplicadas.map((m) => [m.version, m]));
    const disponibles = obtenerArchivosMigracion();
    const { rows: decisiones } = await client.query("SELECT * FROM schema_migrations_decisiones");

    console.log("\n=== ESTADO DE MIGRACIONES (PuntOax) ===");
    for (const mig of disponibles) {
      const aplicada = mapaAplicadas.get(mig.version);
      const decision = decisiones.find(d => d.version === mig.version);
      if (decision) {
        console.log(`[NO APLICABLE] ${mig.version} - ${mig.nombre}: ${decision.motivo}`);
      } else if (aplicada) {
        console.log(`[APLICADA]  ${mig.version} - ${mig.nombre} (el ${new Date(aplicada.aplicada_en).toLocaleString()})`);
      } else {
        console.log(`[PENDIENTE] ${mig.version} - ${mig.nombre}`);
      }
    }
    console.log("=========================================\n");
  } finally {
    client.release();
  }
}

async function main() {
  const comando = process.argv[2] || "up";

  try {
    if (comando === "up") {
      await migrarUp();
    } else if (comando === "down") {
      await migrarDown();
    } else if (comando === "status") {
      await mostrarEstado();
    } else if (comando === "reset") {
      console.log("Reiniciando migraciones...");
      const client = await pool.connect();
      try {
        await asegurarTablaMigraciones(client);
        let aplicadas = await obtenerMigracionesAplicadas(client);
        while (aplicadas.length > 0) {
          await migrarDown();
          aplicadas = await obtenerMigracionesAplicadas(client);
        }
      } finally {
        client.release();
      }
      await migrarUp();
    } else {
      console.log(`Comando desconocido: ${comando}. Usa 'up', 'down', 'status' o 'reset'.`);
    }
  } catch (error) {
    console.error("Error durante la operación de migración:", error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (require.main === module) main();
module.exports = { obtenerArchivosMigracion };
