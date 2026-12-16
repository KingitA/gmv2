"use client"

import { useState, useRef } from "react"
import { ArticuloResultRow } from "@/components/search/ArticuloResultRow"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Loader2, CheckCircle, AlertTriangle, Search, AlertCircle, X } from "lucide-react"
import type { ParseResult, ParsedItem } from "@/lib/actions/ai-order-import"
import { toast } from "sonner"
import { InputMonto } from "@/components/ui/input-monto"
import { moneda, numero } from "@/lib/formato"
import { convertirBultos } from "@/lib/pedidos/bultos-importacion"

interface ReviewPedidoDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  queueItemId: string
  clienteNombre: string
  clienteId: string
  parseResult: ParseResult
  /** Las cantidades leídas son bultos: acá se ven los bultos y las unidades que se cargan */
  enBultos?: boolean
  onConfirm: (itemId: string, items: ParseResult["items"], clienteId: string) => Promise<void>
}

const getConfidenceColor = (conf: string) => {
  switch (conf) {
    case "HIGH": return "bg-green-500"
    case "MEDIUM": return "bg-yellow-500"
    case "LOW": return "bg-red-500"
    default: return "bg-gray-500"
  }
}

/** Celda de cantidad de un pedido en bultos: "1 bulto ×120 = 120 u". */
function CantidadEnBultos({ item, onCambiar }: { item: ParsedItem; onCambiar: (c: Partial<ParsedItem>) => void }) {
  const c = convertirBultos(item)
  const aMano = c.aviso === "sin_bulto" || c.aviso === "no_entero"
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
        <InputMonto decimales={3} soloPositivos className="h-8 w-16 text-center" value={c.bultos} aria-label="Bultos"
          onChange={(n) => onCambiar({ cantidadLeida: n ?? 0 })} />
        <span>{c.bultos === 1 ? "bulto" : "bultos"}{c.porBulto ? ` ×${numero(c.porBulto, 0, 2)}` : ""} =</span>
        {item.matchedProduct && aMano ? (
          <InputMonto decimales={0} soloPositivos className="h-8 w-20 border-amber-400 text-center" value={item.unidadesAMano ?? null} aria-label="Unidades"
            placeholder="unid." onChange={(n) => onCambiar({ unidadesAMano: n ? Math.trunc(n) : null })} />
        ) : (
          <b className="whitespace-nowrap text-sm text-indigo-700">{c.unidades && item.matchedProduct ? `${numero(c.unidades, 0, 2)} u` : "—"}</b>
        )}
      </div>
      {item.matchedProduct && c.aviso && (
        <p className="text-[11px] leading-tight text-amber-700">
          {c.aviso === "sin_bulto" ? "El artículo no tiene cargado el bulto: poné las unidades a mano."
            : c.aviso === "no_entero" ? "No da unidades enteras: poné las unidades a mano."
            : "El bulto figura de 1 unidad: fijate si está bien."}
        </p>
      )}
    </div>
  )
}

export function ReviewPedidoDialog({
  open,
  onOpenChange,
  queueItemId,
  clienteNombre,
  clienteId,
  parseResult,
  enBultos = false,
  onConfirm,
}: ReviewPedidoDialogProps) {
  const [items, setItems] = useState<ParsedItem[]>(parseResult.items)
  const [searchingIdx, setSearchingIdx] = useState<number | null>(null)
  const [productQuery, setProductQuery] = useState("")
  const [productsFound, setProductsFound] = useState<any[]>([])
  const [creating, setCreating] = useState(false)

  // Debounce de 300 ms; el número de secuencia descarta respuestas viejas
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const searchSeq = useRef(0)
  const handleSearchProducts = (term: string) => {
    clearTimeout(searchTimer.current)
    const seq = ++searchSeq.current
    if (term.length < 2) return
    searchTimer.current = setTimeout(async () => {
      const { searchProductos } = await import("@/lib/actions/productos")
      const results = await searchProductos(term)
      if (seq !== searchSeq.current) return
      setProductsFound(results || [])
    }, 300)
  }

  const linkProduct = (idx: number, product: any) => {
    clearTimeout(searchTimer.current); searchSeq.current++
    setItems(prev => prev.map((item, i) => i === idx
      // En bultos las unidades salen solas del bulto del artículo NUEVO
      ? { ...item, matchedProduct: product, confidence: "HIGH", unidadesAMano: null }
      : item
    ))
    setSearchingIdx(null)
    setProductQuery("")
    setProductsFound([])
  }

  const cambiar = (idx: number, cambio: Partial<ParsedItem>) =>
    setItems(prev => prev.map((it, i) => i === idx ? { ...it, ...cambio } : it))

  // Artículos a los que todavía no se les sabe las unidades (sin bulto cargado): no se inventan
  const sinUnidades = enBultos ? items.filter(i => i.matchedProduct && !convertirBultos(i).unidades).length : 0

  const handleConfirm = async () => {
    if (sinUnidades) return
    const validItems = items.filter(i => i.matchedProduct)
    if (validItems.length === 0) {
      toast.error("No hay artículos vinculados")
      return
    }
    setCreating(true)
    try {
      // Única conversión a unidades: sobre una copia, al crear (reintentar no vuelve a multiplicar)
      const enUnidades = enBultos ? items.map(i => ({ ...i, quantity: convertirBultos(i).unidades ?? 0 })) : items
      await onConfirm(queueItemId, enUnidades, clienteId)
      toast.success("Pedido creado exitosamente")
      onOpenChange(false)
    } catch (err: any) {
      toast.error(err.message || "Error al crear el pedido")
    } finally {
      setCreating(false)
    }
  }

  const allHigh = items.every(i => i.confidence === "HIGH")
  const needsAttention = items.filter(i => i.confidence !== "HIGH")
  const conAvisoDeBulto = enBultos ? items.filter(i => i.matchedProduct && convertirBultos(i).aviso).length : 0

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="!w-[95vw] !max-w-[1100px] h-[90vh] flex flex-col p-4 md:p-6 overflow-hidden">
        <DialogHeader className="shrink-0">
          <DialogTitle>Revisar Pedido — {clienteNombre}</DialogTitle>
          <DialogDescription>
            Revisá los artículos detectados. Los marcados en rojo necesitan vinculación manual.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col flex-1 gap-4 min-h-0">
          {/* Errors */}
          {parseResult.errors && parseResult.errors.length > 0 && (
            <div className="bg-destructive/15 p-3 rounded-md text-sm text-destructive flex flex-col gap-1 shrink-0">
              <div className="font-semibold flex items-center gap-2">
                <AlertCircle className="h-4 w-4" />
                Algunos archivos no se pudieron procesar:
              </div>
              <ul className="list-disc list-inside px-2">
                {parseResult.errors.map((err, i) => <li key={i}>{err}</li>)}
              </ul>
            </div>
          )}

          {/* Summary */}
          <div className="flex items-center gap-3 bg-muted/30 p-3 rounded-lg border shrink-0">
            <div className={`p-2 rounded-full ${allHigh ? "bg-green-100 text-green-600" : "bg-orange-100 text-orange-600"}`}>
              {allHigh ? <CheckCircle className="h-5 w-5" /> : <AlertTriangle className="h-5 w-5" />}
            </div>
            <div>
              <p className="font-medium text-sm">
                {items.length} artículos detectados
                {!allHigh && ` — ${needsAttention.length} requieren atención`}
              </p>
              <p className="text-xs text-muted-foreground">Cliente: {clienteNombre}</p>
            </div>
          </div>

          {enBultos && (
            <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm text-indigo-900 shrink-0">
              <b>Pedido en bultos.</b> La primera cantidad son los bultos del archivo; en azul, las <b>unidades que se van a cargar</b>.
              {conAvisoDeBulto > 0 && <span className="font-semibold text-amber-800"> Hay {conAvisoDeBulto} artículo(s) para mirar el bulto.</span>}
            </div>
          )}

          {/* Items table */}
          <ScrollArea className="flex-1 border rounded-md min-h-0 bg-background">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[55%]">Artículo</TableHead>
                  <TableHead className={`${enBultos ? "w-[230px]" : "w-[100px]"} text-center`}>{enBultos ? "Bultos → unidades" : "Cant. (unidades)"}</TableHead>
                  <TableHead className="w-[100px] text-center">Confianza</TableHead>
                  <TableHead className="w-10"><span className="sr-only">Quitar</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item, idx) => (
                  <TableRow key={idx} className={item.confidence !== "HIGH" ? "bg-red-50/50" : ""}>
                    <TableCell>
                      {searchingIdx === idx ? (
                        <div className="flex flex-col gap-1">
                          <div className="relative">
                            <Input
                              autoFocus
                              placeholder="Buscar producto..."
                              className="h-8 text-sm pr-8"
                              value={productQuery}
                              onChange={(e) => {
                                setProductQuery(e.target.value)
                                handleSearchProducts(e.target.value)
                              }}
                            />
                            <button
                              className="absolute right-2 top-1.5 text-muted-foreground hover:text-foreground"
                              onMouseDown={() => setSearchingIdx(null)}
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </div>
                          {productsFound.length > 0 && (
                            <div className="border rounded-lg bg-background max-h-[260px] overflow-y-auto shadow-sm">
                              {productsFound.map(p => (
                                <div
                                  key={p.id}
                                  className="px-3 py-2.5 hover:bg-muted cursor-pointer text-sm border-b last:border-b-0"
                                  onMouseDown={() => linkProduct(idx, p)}
                                >
                                  <ArticuloResultRow articulo={p} size="sm" />
                                  <div className="text-[10px] text-muted-foreground mt-0.5">{moneda(p.precio_venta || p.precio_base)}</div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div
                          className="flex items-center justify-between group cursor-pointer hover:bg-muted/50 p-2 rounded-md"
                          onClick={() => {
                            setSearchingIdx(idx)
                            setProductQuery(item.matchedProduct?.descripcion || item.originalText)
                            handleSearchProducts(item.matchedProduct?.descripcion || item.originalText)
                          }}
                        >
                          {item.matchedProduct ? (
                            <div className="space-y-0.5">
                              <ArticuloResultRow articulo={item.matchedProduct} size="sm" />
                              <div className="text-xs text-muted-foreground">Original: {item.originalText}</div>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <AlertTriangle className="h-4 w-4 text-destructive" />
                              <span className="text-destructive font-bold text-sm underline underline-offset-4">
                                {item.originalText}
                              </span>
                              <span className="text-xs text-destructive/80">(Clic para vincular)</span>
                            </div>
                          )}
                          <Search className="h-4 w-4 text-muted-foreground opacity-0 group-hover:opacity-100" />
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-center">
                      {enBultos ? (
                        <CantidadEnBultos item={item} onCambiar={(c) => cambiar(idx, c)} />
                      ) : (
                        <InputMonto
                          decimales={0} soloPositivos
                          className="h-8 w-20 mx-auto text-center"
                          value={item.quantity}
                          onChange={(n) => cambiar(idx, { quantity: Math.trunc(n ?? 0) })}
                        />
                      )}
                    </TableCell>
                    <TableCell className="text-center">
                      <Badge variant="secondary" className={`${getConfidenceColor(item.confidence)} text-white border-0`}>
                        {item.confidence}
                      </Badge>
                    </TableCell>
                    {/* P2-45: sacar el renglón del pedido (sobre todo los LOW) */}
                    <TableCell className="px-1 text-center">
                      <button type="button" title="Quitar este renglón del pedido" aria-label="Quitar renglón"
                        className="rounded p-1 text-muted-foreground hover:bg-red-100 hover:text-destructive"
                        onClick={() => { setSearchingIdx(null); setItems(prev => prev.filter((_, i) => i !== idx)) }}>
                        <X className="h-4 w-4" />
                      </button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </ScrollArea>

          <div className="flex items-center justify-end gap-2 shrink-0">
            {sinUnidades > 0 && (
              <p className="mr-auto text-sm font-medium text-amber-800">
                Faltan las unidades de {sinUnidades} artículo(s): escribilas a mano o quitá el renglón.
              </p>
            )}
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button onClick={handleConfirm} disabled={creating || sinUnidades > 0 || items.filter(i => i.matchedProduct).length === 0} className="gap-2">
              {creating && <Loader2 className="h-4 w-4 animate-spin" />}
              Crear Pedido ({items.filter(i => i.matchedProduct).length} artículos)
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
