// Al abrir la app, antes de la primera pantalla: compara la segunda copia (respaldo.ts) con la
// base del equipo y repone lo que falte. Después la mantiene al día con la cola de envíos.

import { cajaRespaldo, type ItemOutbox, type Outbox, type Runtime } from "@gm/core"
import type { OpPedido } from "../datasets"
import { almacenBorradores, type AlmacenBorradores, type Borrador } from "./borradores"
import { esPedidoConfirmado, seResguarda } from "./cola"
import { AlmacenGuardados, type Guardado } from "./guardados"
import { Respaldo } from "./respaldo"

/** Lo que se copia de una operación: sin los contadores de reintento (cambian a cada rato). */
const copiaDe = (it: ItemOutbox): ItemOutbox => ({
  ...it, estado: it.estado === "rechazado" ? "rechazado" : "pendiente", intentos: it.intentos > 0 ? 1 : 0, proximoIntentoAt: 0,
  fallosServidor: 0, primerFalloServidorAt: null, error: it.estado === "rechazado" ? it.error : null,
})

/** Copia cada operación que importa apenas entra a la cola, y la saca cuando ya no hace falta. */
export function vigilarCola(outbox: Outbox, respaldo: Respaldo) {
  const terminadas = new Set<string>()
  const mirar = () => {
    for (const it of outbox.noEnviadosSync) if (seResguarda(it) && !terminadas.has(it.key)) respaldo.poner(`o:${it.key}`, copiaDe(it))
  }
  outbox.suscribir(mirar)
  const soltar = (key: string) => {
    terminadas.add(key)
    respaldo.quitar(`o:${key}`)
  }
  outbox.onSoltada(soltar)
  outbox.onAplicado((it) => { if (seResguarda(it)) soltar(it.key) })
  mirar()
}

export interface Recuperado { pedidos: number }

export async function recuperar(copia: Map<string, unknown>, d: { outbox: Outbox; borradores: AlmacenBorradores; guardados: AlmacenGuardados; respaldo: Respaldo }): Promise<Recuperado> {
  let pedidos = 0
  const entradas = [...copia]
  const ops = entradas.filter(([k]) => k.startsWith("o:")).map(([, v]) => v as ItemOutbox).filter((o) => o?.key).sort((a, b) => a.seq - b.seq)
  for (const o of ops) {
    if (await d.outbox.restaurar(o)) pedidos += esPedidoConfirmado(o) ? 1 : 0
    else {
      const it = await d.outbox.item(o.key)
      if (!it || it.estado === "enviado") d.respaldo.quitar(`o:${o.key}`) // ya llegó, o la reemplazó otra
    }
  }
  for (const [k, v] of entradas) {
    if (!k.startsWith("g:")) continue
    const g = v as Guardado
    if (d.guardados.vencido(g)) d.respaldo.quitar(k)
    else if (!d.guardados.uno(g.uid, g.id)) await d.guardados.agregar(g)
  }
  const enCola = new Set((await d.outbox.lista()).filter((o) => o.tipo === "pedido.crear" || o.tipo === "pedido.editar").map((o) => (o.payload as OpPedido).local_id))
  for (const [k, v] of entradas) {
    if (!k.startsWith("b:")) continue
    // Los guardados en vivo no tienen copia: si alguno salió, no se sabe si llegó
    const b = ((c: Borrador) => (c.vivo ? { ...c, vivo: { ...c.vivo, incierto: true } } : c))(v as Borrador)
    const uid = k.split(":")[1]!
    const hay = d.borradores.de(uid, b.clienteId)
    if (hay?.localId === b.localId) {
      // El mismo pedido en los dos lados: vale el último cambio
      if (b.actualizadoAt > hay.actualizadoAt) await d.borradores.guardar(uid, b)
      continue
    }
    if (enCola.has(b.localId) || d.guardados.tieneLocalId(b.localId)) {
      // Ya se confirmó o se descartó: la app se cerró justo antes de borrar esta copia
      if (!hay) d.respaldo.quitar(k)
      continue
    }
    if (!b.items?.length) continue
    pedidos++
    if (!hay?.items.length) await d.borradores.guardar(uid, b)
    else await d.guardados.agregar({ id: `recuperado:${b.localId}`, uid, clase: "recuperado", borrador: b, motivo: "Se recuperó de la copia de seguridad del teléfono." })
  }
  // Y al revés: lo que está en la base y todavía no tenía copia (primera vez con esta versión)
  for (const [uid, b] of d.borradores.conUsuario()) d.respaldo.poner(`b:${uid}:${b.clienteId}`, b)
  for (const g of d.guardados.todos()) d.respaldo.poner(`g:${g.uid}:${g.id}`, g)
  return { pedidos }
}

export interface Resguardo { respaldo: Respaldo; guardados: AlmacenGuardados; recuperado: Recuperado | null }
const resguardos = new WeakMap<object, Resguardo>()

/** Lo arma main.tsx al abrir; las pantallas usan el mismo. */
export function resguardoDe(rt: Pick<Runtime, "db" | "config">): Resguardo {
  let r = resguardos.get(rt)
  if (!r) {
    const respaldo = new Respaldo(cajaRespaldo(rt.config.app))
    const borradores = almacenBorradores(rt, respaldo)
    resguardos.set(rt, (r = { respaldo, guardados: new AlmacenGuardados(rt, borradores.escritor, respaldo), recuperado: null }))
  }
  return r
}

export async function armarResguardo(rt: Runtime): Promise<void> {
  const r = resguardoDe(rt)
  const borradores = almacenBorradores(rt)
  const copia = await r.respaldo.abrir().catch((e) => { console.error("[respaldo] no se pudo leer", e); return new Map<string, unknown>() })
  try {
    await borradores.cargar()
    await r.guardados.cargar()
    r.recuperado = await recuperar(copia, { outbox: rt.outbox, borradores, guardados: r.guardados, respaldo: r.respaldo })
  } finally {
    vigilarCola(rt.outbox, r.respaldo)
  }
}
