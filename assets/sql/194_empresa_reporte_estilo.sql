-- ============================================================================
-- 194 · Formato de reportes exportados por empresa (2026-12-03)
-- empresa_config.reporte_estilo = { tema, color, cebra, emisor, logo, fuente,
--   tamano, filtros, bordes }. Lo edita la tarjeta «🎨 Formato de reportes»
--   del tab Configuración de cada módulo (shared/reporte-estilo.js).
-- Solo estructura (DDL): no necesita fijar tenant.
-- ============================================================================
ALTER TABLE public.empresa_config ADD COLUMN IF NOT EXISTS reporte_estilo jsonb;
COMMENT ON COLUMN public.empresa_config.reporte_estilo IS
  'Formato de Excel/PDF exportados: {tema: moderno|clasico|minimal|contraste, color, cebra, emisor, logo, fuente, tamano, filtros, bordes}';

SELECT id, ruc, reporte_estilo FROM public.empresa_config ORDER BY id;
