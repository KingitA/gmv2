"use client"

import { useState, useEffect, useRef, useCallback } from "react"
import { parseOrderFile, processMatches, type ParseResult } from "@/lib/actions/ai-order-import"
import { createPedido } from "@/lib/actions/pedidos"
import { notaImportacionArchivos } from "@/lib/pedidos/nota-origen"
import { convertirBultos } from "@/lib/pedidos/bultos-importacion"

export type QueueItemStatus = "waiting" | "processing" | "needs_review" | "done" | "error"

// Condiciones del pedido tal como las recibe createPedido (las arma el panel
// compartido: lib/pedidos/condiciones-form.ts → condicionesParaPedido).
export type PedidoOverrides = Partial<Omit<Parameters<typeof createPedido>[0], "cliente_id" | "items" | "observaciones" | "nota_origen">>


export type QueueItem = {
  id: string
  clienteId: string
  clienteNombre: string
  files: File[]
  status: QueueItemStatus
  overrides?: PedidoOverrides
  /** Escrita a mano en el modal (va al pie de los comprobantes) */
  observaciones?: string
  /** Las cantidades del archivo son bultos (tilde del modal): se cargan en unidades */
  enBultos?: boolean
  parseResult?: ParseResult
  pedidoNumero?: string
  pedidoId?: string
  error?: string
  addedAt: Date
}

export function useOrderQueue(onOrderCreated?: () => void) {
  const [queue, setQueue] = useState<QueueItem[]>([])
  const processingRef = useRef(false)

  const addToQueue = useCallback((clienteId: string, clienteNombre: string, files: File[], overrides?: PedidoOverrides, observaciones?: string, enBultos = false) => {
    const item: QueueItem = {
      id: crypto.randomUUID(),
      clienteId,
      clienteNombre,
      files,
      overrides,
      observaciones: observaciones?.trim() || undefined,
      enBultos,
      status: "waiting",
      addedAt: new Date(),
    }
    setQueue(prev => [...prev, item])
  }, [])

  const updateItem = useCallback((id: string, changes: Partial<QueueItem>) => {
    setQueue(prev => prev.map(item => item.id === id ? { ...item, ...changes } : item))
  }, [])

  const removeFromQueue = useCallback((id: string) => {
    setQueue(prev => prev.filter(item => item.id !== id))
  }, [])

  // Sequential processor: watches queue and processes one at a time
  useEffect(() => {
    const nextWaiting = queue.find(item => item.status === "waiting")
    const isProcessing = queue.some(item => item.status === "processing")

    if (!nextWaiting || isProcessing || processingRef.current) return

    processingRef.current = true
    updateItem(nextWaiting.id, { status: "processing" })

    const process = async () => {
      try {
        // Build FormData from the stored files
        const formData = new FormData()
        for (const file of nextWaiting.files) {
          formData.append("file", file)
        }

        const parseResult = await parseOrderFile(formData)

        if (parseResult.items.length === 0 && parseResult.errors && parseResult.errors.length > 0) {
          throw new Error(parseResult.errors[0])
        }

        // Un mismo artículo repetido en el resultado = casi seguro un duplicado
        // (mismo archivo dos veces, o el parser leyó la lista doble). NUNCA se
        // auto-crea: baja a revisión manual para que una persona lo vea.
        const matchedIds = parseResult.items.filter(i => i.matchedProduct).map(i => i.matchedProduct!.id)
        const hayDuplicados = new Set(matchedIds).size !== matchedIds.length

        // En bultos: si a algún artículo le falta el bulto (o es raro), lo mira una persona
        const unidadesDe = (i: ParseResult["items"][number]) => nextWaiting.enBultos ? convertirBultos(i).unidades : i.quantity
        const bultosClaros = !nextWaiting.enBultos || parseResult.items.every(i => convertirBultos(i).aviso === null && !!convertirBultos(i).unidades)

        // Check if all items are high confidence and we have the client
        const allHigh = parseResult.items.length > 0 && !hayDuplicados && bultosClaros &&
          parseResult.items.every(i => i.confidence === "HIGH" && i.matchedProduct)

        if (allHigh) {
          // Auto-create order
          const pedido = await createPedido({
            cliente_id: nextWaiting.clienteId,
            items: parseResult.items.map(i => ({
              producto_id: i.matchedProduct!.id,
              cantidad: unidadesDe(i)!,
              precio_unitario: i.matchedProduct!.precio_base || 0,
              descuento: 0,
            })),
            // Nota del sistema con los archivos (solo pedido) + lo escrito a mano (también comprobantes)
            nota_origen: notaImportacionArchivos(nextWaiting.files.map((f) => f.name), { enBultos: nextWaiting.enBultos }),
            observaciones: nextWaiting.observaciones,
            ...nextWaiting.overrides,
          })
          updateItem(nextWaiting.id, {
            status: "done",
            pedidoNumero: pedido.numero_pedido,
            pedidoId: pedido.id,
            parseResult,
          })
          onOrderCreated?.()
          // Auto-remove from queue after brief confirmation window
          setTimeout(() => removeFromQueue(nextWaiting.id), 1500)
        } else {
          // Needs manual review
          updateItem(nextWaiting.id, {
            status: "needs_review",
            parseResult,
          })
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Error desconocido"
        updateItem(nextWaiting.id, { status: "error", error: msg })
      } finally {
        processingRef.current = false
      }
    }

    process()
  }, [queue, updateItem, onOrderCreated])

  // `items` llega con `quantity` ya en UNIDADES (en bultos, la revisión las calculó)
  const confirmOrder = useCallback(async (
    itemId: string,
    items: ParseResult["items"],
    clienteId: string
  ) => {
    const validItems = items.filter(i => i.matchedProduct)
    if (validItems.length === 0) throw new Error("No hay artículos válidos")

    const queueItem = queue.find(q => q.id === itemId)
    const pedido = await createPedido({
      cliente_id: clienteId,
      items: validItems.map(i => ({
        producto_id: i.matchedProduct!.id,
        cantidad: i.quantity,
        precio_unitario: i.matchedProduct!.precio_base || 0,
        descuento: 0,
      })),
      nota_origen: notaImportacionArchivos((queueItem?.files ?? []).map((f) => f.name), { enBultos: queueItem?.enBultos }),
      observaciones: queueItem?.observaciones,
      ...queueItem?.overrides,
    })

    updateItem(itemId, {
      status: "done",
      pedidoNumero: pedido.numero_pedido,
      pedidoId: pedido.id,
    })
    onOrderCreated?.()
    // Auto-remove from queue after brief confirmation window
    setTimeout(() => removeFromQueue(itemId), 1500)
    return pedido
  }, [updateItem, removeFromQueue, onOrderCreated])

  const retryItem = useCallback((id: string) => {
    updateItem(id, { status: "waiting", error: undefined, parseResult: undefined })
  }, [updateItem])

  const pendingCount = queue.filter(i => i.status === "waiting" || i.status === "processing").length
  const reviewCount = queue.filter(i => i.status === "needs_review").length

  return {
    queue,
    addToQueue,
    removeFromQueue,
    confirmOrder,
    retryItem,
    pendingCount,
    reviewCount,
  }
}
