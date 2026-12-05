-- 204: vincula cada línea (lote) de la guía de traslado de una OS con el diseño al que va. Idempotente.
ALTER TABLE os_envio_lineas ADD COLUMN IF NOT EXISTS diseno_id bigint REFERENCES disenos_estampado(id);
CREATE INDEX IF NOT EXISTS idx_os_envio_lineas_diseno ON os_envio_lineas(diseno_id);
