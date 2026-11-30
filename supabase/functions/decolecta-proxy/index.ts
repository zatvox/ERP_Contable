// ============================================================================
// DECOLECTA-PROXY — Edge Function (Supabase): puente navegador → API Decolecta
// v2 (2026-11-26, SQL 177): CACHÉ + HISTORIAL EN EL SERVIDOR
// ============================================================================
// Por qué un proxy: Decolecta no acepta llamadas del navegador (sin CORS) y el
// token no debe viajar al frontend. El token vive como secreto DECOLECTA_TOKEN.
//
// Novedades v2:
//  · Antes de gastar 1 crédito mira decolecta_cache:
//      DNI → siempre · RUC → 30 días (decolecta_config.dias_cache_ruc)
//      RUC/DNI no encontrado → 1 día · T.C. de una fecha → siempre si existe;
//      si aún no estaba publicado, no reintenta antes de 3 h (horas_reintento_tc).
//    `forzar: true` en el body salta la caché (botón "consultar de nuevo").
//  · Registra CADA llamada real a Decolecta en decolecta_consultas_log (también
//    las que vuelven con error: igual consumen) y las respondidas desde caché
//    (consumio = false), con usuario, tenant y módulo de origen.
//  · Responde SIEMPRE 200 con el JSON de Decolecta + `error` si falló + `_genko`
//    { fuente: 'api' | 'cache', consultado_at, status }. Así el ERP sabe que el
//    servidor ya registró la consulta y no la duplica.
//
// Deploy (desde la carpeta erp_v2, con la Supabase CLI ya vinculada):
//    supabase functions deploy decolecta-proxy --no-verify-jwt
// (SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY ya existen en toda Edge Function.)
// ============================================================================

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const SB_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

const responder = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } })

/** REST de Supabase con service role (salta RLS: tablas internas de auditoría y caché). */
async function rest(path: string, init: RequestInit = {}) {
  if (!SB_URL || !SB_KEY) return null
  try {
    const r = await fetch(`${SB_URL}/rest/v1/${path}`, {
      ...init,
      headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    })
    if (!r.ok) { console.warn(`rest ${path} → ${r.status} ${await r.text()}`); return null }
    const t = await r.text()
    return t ? JSON.parse(t) : null
  } catch (e) { console.warn('rest error', path, e); return null }
}

/** auth.uid del que llama (se lee del JWT sin verificar: solo es para auditar quién consultó). */
function authIdDe(req: Request): string | null {
  try {
    const tok = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const p = JSON.parse(atob(tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    return p?.role === 'authenticated' && p?.sub ? String(p.sub) : null
  } catch { return null }
}

const hoyLima = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10)

function resumen(tipo: string, d: Record<string, unknown>): string | null {
  if (tipo === 'ruc') return (d.razon_social as string) ?? null
  if (tipo === 'dni') return (d.full_name as string) || ([d.first_name, d.first_last_name, d.second_last_name].filter(Boolean).join(' ') || null)
  if (tipo === 'tc' && d.sell_price) return `C ${d.buy_price} · V ${d.sell_price}`
  return null
}
const mensajeDe = (d: Record<string, unknown>, status: number) =>
  (d?.error as string) || (d?.message as string) || (status === 404 ? 'No encontrado' : `Decolecta respondió ${status}`)

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS })

  try {
    const { tipo, numero, fecha, forzar, origen } = await req.json()
    if (!tipo || !['ruc', 'dni', 'tc'].includes(tipo)) return responder({ error: 'tipo debe ser "ruc", "dni" o "tc"' }, 400)
    const num = String(numero || '').trim()
    const fec = String(fecha || '').trim()
    if (tipo === 'tc' && fec && !/^\d{4}-\d{2}-\d{2}$/.test(fec)) return responder({ error: 'fecha debe ser YYYY-MM-DD' }, 400)
    if (tipo === 'ruc' && !/^\d{11}$/.test(num)) return responder({ error: 'El RUC debe tener 11 dígitos' }, 400)
    if (tipo === 'dni' && !/^\d{8}$/.test(num)) return responder({ error: 'El DNI debe tener 8 dígitos' }, 400)
    const clave = tipo === 'tc' ? (fec || hoyLima()) : num
    const origenModulo = String(origen || '').slice(0, 60) || null

    // Quién consulta (para el historial)
    const authId = authIdDe(req)
    let user: { id: number; tenant_id: number } | null = null
    if (authId) {
      const u = await rest(`users?select=id,tenant_id&auth_id=eq.${authId}&limit=1`)
      user = u?.[0] ?? null
    }
    const registrar = (fila: Record<string, unknown>) => rest('decolecta_consultas_log', {
      method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        tipo, numero: clave, origen_modulo: origenModulo, auth_id: authId, created_by: user?.id ?? null,
        ...(user?.tenant_id ? { tenant_id: user.tenant_id } : {}), ...fila,
      }),
    })

    // 1) Caché
    const cfgRows = await rest('decolecta_config?select=dias_cache_ruc,horas_reintento_tc&id=eq.1')
    const diasRuc = cfgRows?.[0]?.dias_cache_ruc ?? 30
    const horasTc = cfgRows?.[0]?.horas_reintento_tc ?? 3
    if (!forzar) {
      const c = (await rest(`decolecta_cache?select=respuesta,status_http,consultado_at&tipo=eq.${tipo}&clave=eq.${encodeURIComponent(clave)}&limit=1`))?.[0]
      if (c) {
        const horas = (Date.now() - new Date(c.consultado_at).getTime()) / 3_600_000
        const ok = c.status_http >= 200 && c.status_http < 300
        const vigente = tipo === 'dni' ? (ok || horas < 24)
          : tipo === 'ruc' ? (ok ? horas < diasRuc * 24 : horas < 24)
          : (ok || horas < horasTc)
        if (vigente) {
          const d = (c.respuesta ?? {}) as Record<string, unknown>
          await registrar({ fuente: 'cache', consumio: false, exitosa: ok, status_http: c.status_http,
            resultado: ok ? resumen(tipo, d) : null, mensaje_error: ok ? null : mensajeDe(d, c.status_http) })
          return responder({ ...d, ...(ok ? {} : { error: mensajeDe(d, c.status_http) }),
            _genko: { fuente: 'cache', consultado_at: c.consultado_at, status: c.status_http } })
        }
      }
    }

    // 2) Llamada real (consume 1 crédito, salga bien o mal)
    const token = Deno.env.get('DECOLECTA_TOKEN')
    if (!token) return responder({ error: 'DECOLECTA_TOKEN no configurado en los secretos de Supabase' }, 500)
    const url = tipo === 'ruc' ? `https://api.decolecta.com/v1/sunat/ruc?numero=${num}`
      : tipo === 'dni' ? `https://api.decolecta.com/v1/reniec/dni?numero=${num}`
      : `https://api.decolecta.com/v1/tipo-cambio/sunat${fec ? `?date=${fec}` : ''}`
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token.trim()}`, 'Content-Type': 'application/json' } })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    const ok = res.ok && !data?.error && (tipo !== 'tc' || Number(data?.sell_price) > 0)
    const status = ok ? res.status : (res.ok ? 404 : res.status)

    await registrar({ fuente: 'api', consumio: true, exitosa: ok, status_http: res.status,
      resultado: ok ? resumen(tipo, data) : null,
      mensaje_error: ok ? null : mensajeDe(data, res.status) })
    // Cuota agotada / token inválido: no se guarda en caché (no es un dato del documento)
    if (![401, 402, 403, 429].includes(res.status) && res.status < 500) {
      await rest('decolecta_cache?on_conflict=tipo,clave', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({ tipo, clave, respuesta: data, status_http: status, consultado_at: new Date().toISOString() }),
      })
    }

    return responder({ ...data, ...(ok ? {} : { error: mensajeDe(data, res.status) }),
      _genko: { fuente: 'api', consultado_at: new Date().toISOString(), status: res.status } })
  } catch (err) {
    return responder({ error: `Error interno del proxy: ${err instanceof Error ? err.message : String(err)}` }, 500)
  }
})
