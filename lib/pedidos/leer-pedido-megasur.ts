/**
 * Lector FIJO de los mails "[Megasur] Nuevo pedido #(NNNNN)" de la tienda web (Juan 04/12/2026).
 *
 * Esos mails traen siempre la misma tabla: "ARTÍCULO (#código) | cantidad | $precio". Leerlos con
 * la IA metía errores de cantidad (pedido 2385: el mail decía 1 balde y entró 3). Acá se leen
 * tal cual, sin IA: el código y la cantidad salen del mail, exactos.
 *
 * Si el texto no tiene la forma esperada (o algo no cierra), devuelve null y el pedido sigue por
 * la IA como siempre. Nunca devuelve un pedido a medias.
 */

export type RenglonMegasur = { code: string; description: string; quantity: number; precio: number }
export type PedidoMegasur = { customer: string | null; numero: string | null; items: RenglonMegasur[] }

const aNumero = (s: string) => Number(s.replace(/,/g, "")) // formato de la web: 1,234.56

export function leerPedidoMegasur(texto: string): PedidoMegasur | null {
  if (!texto || !/Megasur/i.test(texto) || !/Nuevo pedido/i.test(texto)) return null
  const plano = texto.replace(/\s+/g, " ")
  const ini = plano.search(/Producto\s*\|?\s*Cantidad\s*\|?\s*Precio/i)
  if (ini < 0) return null
  const finRel = plano.slice(ini).search(/Subtotal\s*:/i)
  if (finRel < 0) return null
  const tabla = plano.slice(ini, ini + finRel).replace(/^Producto\s*\|?\s*Cantidad\s*\|?\s*Precio\s*\|?/i, "")

  // DESCRIPCIÓN (#código) | cantidad | $ precio |
  const re = /([^|$]*?)\(#([A-Za-z0-9-]+)\)\s*\|?\s*(\d+)\s*\|?\s*\$\s*([\d.,]+)\s*\|?/g
  const items: RenglonMegasur[] = []
  let m: RegExpExecArray | null
  let consumido = 0
  while ((m = re.exec(tabla))) {
    // Lo que quedó entre un renglón y el siguiente tiene que ser solo espacios / separadores
    if (tabla.slice(consumido, m.index).replace(/[\s|]/g, "") !== "") return null
    consumido = re.lastIndex
    const cantidad = Number(m[3])
    if (!(cantidad > 0)) return null
    items.push({
      code: m[2],
      description: m[1].replace(/^[\s|]+|[\s|]+$/g, "").replace(/-$/, "").trim(),
      quantity: cantidad,
      precio: aNumero(m[4]),
    })
  }
  if (!items.length || tabla.slice(consumido).replace(/[\s|]/g, "") !== "") return null
  // Control: la cantidad de "(#código)" de la tabla = renglones leídos
  if ((tabla.match(/\(#/g) || []).length !== items.length) return null
  // Control: la suma de los renglones = el subtotal del mail (si no cierra, que lo lea la IA y lo revise una persona)
  const sub = /Subtotal\s*:\s*\$?\s*([\d.,]+)/i.exec(plano)
  if (sub) {
    const suma = items.reduce((s, i) => s + i.precio, 0)
    if (Math.abs(suma - aNumero(sub[1])) > 1) return null
  }

  const cli = /pedido de\s+(.+?)\s*:/i.exec(plano)
  const num = /Nuevo pedido:?\s*#\(?(\d+)\)?/i.exec(plano)
  return { customer: cli ? cli[1].trim() : null, numero: num ? num[1] : null, items }
}
