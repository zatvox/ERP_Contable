// Demo sin login ni Supabase: todo vive en memoria.
import { montarGenko } from '../assets/js/genko/widget.js?v=37'
import { montarOficina } from '../assets/js/genko/oficina.js?v=37'

const incidencias = [
  { id: 1, codigo: 'INC-0001', titulo: 'Ejemplo: un costo se guardó dos veces', estado: 'resuelta', severidad: 'bloqueante', solucion: 'Se bloqueó el doble clic.' },
  { id: 2, codigo: 'INC-0002', titulo: 'Ejemplo: falta una columna en el reporte', estado: 'analisis', severidad: 'media' },
  { id: 3, codigo: 'INC-0003', titulo: 'Ejemplo: quiero editar el importe pagado', estado: 'nueva', severidad: 'alta' },
]
const preguntas = [{ id: 1, pregunta: 'Ejemplo: ¿cómo emito una guía parcial?', sin_respuesta: true, hoy: true }]
const copia = () => ({ incidencias: incidencias.map(i => ({ ...i })), preguntas: preguntas.map(p => ({ ...p })) })

document.getElementById('entrar').onclick = () => {
  const oficina = montarOficina(document.getElementById('oficina'), {
    datos: async () => copia(),
    borrador: async () => ({ respuesta: '---\ntitulo: Ejemplo de borrador\nmodulo: general\n---\nCon la IA conectada aquí aparece el artículo.' }),
  })
  montarGenko({
    usuario: () => 'Invitado',
    preguntar: async ({ pregunta, fragmentos }) => { preguntas.unshift({ id: Date.now(), pregunta, sin_respuesta: !fragmentos.length, hoy: true }); oficina.cargar(); return null },
    misTickets: async () => ({ data: copia().incidencias }),
    verificar: async id => { incidencias.find(i => i.id === id).estado = 'verificada'; oficina.cargar(); return {} },
    reportar: pre => {
      const titulo = prompt('¿Qué pasó? (demo)', pre.titulo || '')
      if (!titulo) return
      const n = incidencias.length + 1
      incidencias.unshift({ id: n, codigo: 'INC-000' + n, titulo, estado: 'nueva', severidad: 'media' }); oficina.cargar()
    },
  }, { pagina: 'ventas' })
}
