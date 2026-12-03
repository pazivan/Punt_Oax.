-- Referencia espacial INEGI/SEPOMEX por municipio en PostGIS para validar coherencia de direcciones (#160).
ALTER TABLE municipios
  ADD COLUMN IF NOT EXISTS latitud_ref double precision,
  ADD COLUMN IF NOT EXISTS longitud_ref double precision,
  ADD COLUMN IF NOT EXISTS radio_km numeric(6,2),
  ADD COLUMN IF NOT EXISTS ubicacion_ref geography(Point, 4326);

WITH ref(cvegeo, lat, lng, radio) AS (
  VALUES
  ('20002', 18.5385, -96.6055, 32),
  ('20005', 16.5035, -95.061, 28),
  ('20006', 17.4575, -97.226, 28),
  ('20014', 16.5615, -95.0965, 22),
  ('20023', 16.9925, -96.779, 16),
  ('20028', 16.5635, -96.731, 28),
  ('20030', 16.4865, -95.043, 15),
  ('20031', 17.056, -96.0645, 24),
  ('20039', 17.8075, -97.7764, 28),
  ('20041', 18.131, -96.843, 22),
  ('20042', 17.331, -96.487, 32),
  ('20043', 16.4361, -95.0198, 32),
  ('20044', 18.1085, -95.879, 28),
  ('20057', 16.879, -95.0395, 40),
  ('20059', 16.3265, -96.5955, 30),
  ('20067', 17.0689, -96.7236, 18),
  ('20068', 16.7915, -96.6745, 22),
  ('20073', 17.0265, -97.929, 32),
  ('20079', 16.1825, -95.1958, 24),
  ('20087', 17.066, -96.674, 12),
  ('20091', 17.101, -96.666, 14),
  ('20107', 17.0285, -96.698, 12),
  ('20115', 16.956, -96.7065, 15),
  ('20124', 16.327, -95.2245, 22),
  ('20157', 17.1025, -96.762, 12),
  ('20174', 16.988, -96.716, 12),
  ('20184', 18.0858, -96.1244, 35),
  ('20227', 17.1275, -96.8015, 14),
  ('20277', 16.516, -96.9775, 38),
  ('20293', 17.144, -96.757, 16),
  ('20318', 15.872, -97.077, 32),
  ('20324', 15.7455, -96.4665, 30),
  ('20327', 16.3708, -94.1914, 34),
  ('20334', 16.129, -97.6095, 42),
  ('20338', 17.206, -96.7985, 15),
  ('20350', 17.058, -96.673, 12),
  ('20375', 17.0585, -96.6835, 10),
  ('20385', 17.026, -96.7495, 16),
  ('20390', 17.063, -96.696, 12),
  ('20397', 17.2685, -97.6805, 30),
  ('20399', 17.099, -96.779, 14),
  ('20401', 15.844, -96.942, 32),
  ('20409', 17.0465, -96.636, 12),
  ('20413', 15.834, -96.322, 35),
  ('20482', 16.3415, -98.0535, 36),
  ('20515', 16.3245, -95.241, 36),
  ('20545', 18.1325, -97.0725, 22),
  ('20551', 16.9545, -96.476, 25),
  ('20553', 17.061, -96.6504, 16),
  ('20557', 16.4745, -94.831, 20),
  ('20565', 16.9505, -96.7495, 18),
  ('20570', 16.8705, -96.7845, 28)
)
UPDATE municipios m
SET latitud_ref = ref.lat,
    longitud_ref = ref.lng,
    radio_km = ref.radio,
    ubicacion_ref = ST_SetSRID(ST_MakePoint(ref.lng, ref.lat), 4326)::geography
FROM ref
WHERE m.cvegeo = ref.cvegeo;

CREATE INDEX IF NOT EXISTS idx_municipios_ubicacion_ref
  ON municipios USING GIST (ubicacion_ref)
  WHERE ubicacion_ref IS NOT NULL;

CREATE OR REPLACE FUNCTION distancia_municipio_postgis_km(
  p_cvegeo varchar,
  p_lat double precision,
  p_lng double precision
) RETURNS double precision
LANGUAGE sql STABLE STRICT AS $$
  SELECT (ST_Distance(
    m.ubicacion_ref,
    ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326)::geography
  ) / 1000.0)::double precision
  FROM municipios m
  WHERE m.cvegeo = p_cvegeo AND m.ubicacion_ref IS NOT NULL;
$$;
