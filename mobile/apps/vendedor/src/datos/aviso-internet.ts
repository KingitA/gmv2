// Mantiene al día el aviso de Android: con algo en la cola queda programado (con el texto de lo
// que hay AHORA); con la cola vacía se cancela.

import { alCambiarPrimerPlano, plataformaAvisos, type PlataformaAvisos, type Runtime } from "@gm/core"
import { avisoInternet } from "./resumen-cola"
import { tandaDe } from "./tanda"

export function mantenerAviso(outbox: Pick<Runtime["outbox"], "suscribir" | "noEnviadosSync">, plat: PlataformaAvisos) {
  let ultimo: string | null | undefined
  const mirar = () => {
    const a = avisoInternet(outbox.noEnviadosSync)
    const firma = a && a.texto
    if (firma === ultimo) return
    ultimo = firma
    void (a ? plat.programar(a.titulo, a.texto) : plat.cancelar()).catch((e) => {
      ultimo = undefined
      console.error("[aviso internet]", e)
    })
  }
  outbox.suscribir(mirar)
  mirar()
}

export function avisarCuandoVuelvaInternet(rt: Runtime) {
  const plat = plataformaAvisos()
  if (!plat) return
  mantenerAviso(rt.outbox, plat)
  // Entró tocando el aviso: la franja de envío se ve aunque sea un solo pedido
  const mirar = () => void plat.abiertaPorAviso().then((si) => { if (si) { tandaDe(rt).mostrarSiempre(); void rt.sync.todo() } }).catch(() => {})
  mirar()
  alCambiarPrimerPlano((activo) => activo && mirar())
}
