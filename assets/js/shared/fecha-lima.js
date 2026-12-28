// ============================================================================
// shared/fecha-lima.js — La fecha de HOY en Lima, no en UTC (2026-12-24)
// ----------------------------------------------------------------------------
// Perú es UTC-5. `new Date().toISOString().slice(0,10)` devuelve la fecha UTC,
// así que a partir de las 19:00 hora de Lima ya entrega el día SIGUIENTE: un
// cobro registrado a las 8 de la noche quedaba fechado mañana, y el reporte
// del día no lo veía. Este helper usa 'en-CA', que formatea como AAAA-MM-DD.
// ============================================================================
export const hoyLima = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' })

/** Fecha de Lima de un timestamp cualquiera (para agrupar por día). */
export const diaLima = (ts) => new Date(ts).toLocaleDateString('en-CA', { timeZone: 'America/Lima' })
