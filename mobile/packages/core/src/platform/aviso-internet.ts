import { Capacitor, registerPlugin } from "@capacitor/core"

// "Volvió internet. Tocá para enviar N pedidos" con la app cerrada (plugin GmAvisos,
// mobile/packages/capacitor-avisos; MOBILE.md → "Aviso de que volvió internet").
// En el navegador no hace nada.

interface GmAvisosPlugin {
  programar(o: { titulo: string; texto: string }): Promise<void>
  cancelar(): Promise<void>
  abiertaPorAviso(): Promise<{ valor: boolean }>
}
const GmAvisos = registerPlugin<GmAvisosPlugin>("GmAvisos")
const nativo = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("GmAvisos")

export interface PlataformaAvisos {
  programar(titulo: string, texto: string): Promise<void>
  cancelar(): Promise<void>
  abiertaPorAviso(): Promise<boolean>
}

export function plataformaAvisos(): PlataformaAvisos | null {
  if (!nativo()) return null
  return {
    programar: (titulo, texto) => GmAvisos.programar({ titulo, texto }),
    cancelar: () => GmAvisos.cancelar(),
    abiertaPorAviso: async () => (await GmAvisos.abiertaPorAviso()).valor,
  }
}
