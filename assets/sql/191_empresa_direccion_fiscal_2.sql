-- 191: 2.º domicilio fiscal (establecimiento anexo) en la ficha de empresa. Idempotente.
ALTER TABLE empresa_config ADD COLUMN IF NOT EXISTS direccion_2 varchar(300);
