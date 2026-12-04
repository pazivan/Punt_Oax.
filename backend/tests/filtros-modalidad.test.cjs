const { test } = require("node:test");
const assert = require("node:assert/strict");
const { construirCondicionesFiltroClinicas } = require("../filtrosClinicas");

test("#165: construirCondicionesFiltroClinicas valida valores canonicos de modalidad, tipo_institucion y horario", () => {
  assert.ok(construirCondicionesFiltroClinicas({ modalidad_atencion: "gratis" }).error);
  assert.ok(construirCondicionesFiltroClinicas({ modalidad_atencion: "500" }).error);
  assert.ok(construirCondicionesFiltroClinicas({ tipo_institucion: "gobierno" }).error);
  assert.ok(construirCondicionesFiltroClinicas({ horario: "nocturno" }).error);
  assert.ok(construirCondicionesFiltroClinicas({ modalidad_atencion: ["gratuita", "mixta"] }).error);

  const combinado = construirCondicionesFiltroClinicas({
    servicios: "Aborto",
    modalidad_atencion: "gratuita",
    tipo_institucion: "publica",
    horario: "lunes-viernes",
  });
  assert.equal(combinado.error, undefined);
  const sql = combinado.condiciones.join(" AND ");
  assert.match(sql, /c\.tipo_institucion = \$1/);
  assert.match(sql, /h\.dia_semana BETWEEN 1 AND 5/);
  assert.match(sql, /\(to_jsonb\(cs\)->>'modalidad_atencion'\) = \$3/);
  assert.deepEqual(combinado.valores, ["publica", ["ile"], "gratuita"]);
});

test("#165: filtro SQL por servicio + modalidad evalua la misma fila clinicas_servicios sin mezclar ITS con ILE", () => {
  const ileGratuita = construirCondicionesFiltroClinicas({
    servicios: "ILE",
    modalidad_atencion: "gratuita",
  });
  assert.equal(ileGratuita.error, undefined);
  assert.equal(ileGratuita.condiciones.length, 2);
  // Una sola subconsulta EXISTS liga categoria 'ile' y modalidad 'gratuita' sobre el mismo registro cs
  assert.match(ileGratuita.condiciones[1], /FROM clinicas_servicios cs[\s\S]*unnest\(\$1::text\[\]\)[\s\S]*modalidad_atencion'\)\s*=\s*\$2/);
  assert.deepEqual(ileGratuita.valores, [["ile"], "gratuita"]);

  const ambosMixta = construirCondicionesFiltroClinicas({
    servicios: "Ambos",
    modalidad_atencion: "mixta",
  });
  assert.equal(ambosMixta.error, undefined);
  const sqlAmbos = ambosMixta.condiciones.join(" AND ");
  assert.match(sqlAmbos, /IN \('gratuita', 'de_pago', 'mixta'\)/);
  assert.match(sqlAmbos, /'gratuita'[\s\S]*'de_pago'/);

  const sinServicioGratuita = construirCondicionesFiltroClinicas({
    modalidad_atencion: "gratuita",
  });
  assert.equal(sinServicioGratuita.error, undefined);
  const sqlGeneral = sinServicioGratuita.condiciones.join(" AND ");
  // Exige al menos un servicio gratuito y ningún servicio activo con modalidad distinta o nula
  assert.match(sqlGeneral, /NOT EXISTS[\s\S]*COALESCE\(to_jsonb\(cs\)->>'modalidad_atencion', ''\) <> \$1/);
});
