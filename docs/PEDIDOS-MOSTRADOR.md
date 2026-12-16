# Pedido por mostrador e importación en bultos (16/12/2026)

## Pedido por mostrador (`/clientes-pedidos/nuevo`)

Misma forma de levantar el pedido que la app del vendedor. No confundir con `/mostrador`
(venta en un paso: factura y cobra), que no cambió.

- **Pantalla:** `components/pedidos/toma/` (elegir cliente → catálogo + pedido a la derecha).
- **Reglas compartidas con la app** (`lib/vendedor/isomorfico.ts`, alias `@gm/vendedor`): cantidades y
  mínimos `lib/pedidos/pasos-cantidad.ts`, árbol `lib/vendedor/arbol-catalogo.ts`, orden, colores
  `lib/vendedor/tintes-catalogo.ts`. Un cambio ahí cambia las dos.
- **Catálogo:** `lib/vendedor/catalogo-servidor.ts`, usado por `/api/vendedor/*` y `/api/mostrador/*`.
  Cada vista trae lo suyo, nunca el catálogo entero. Permiso de la oficina: `tomar_pedidos`.
- **Precios:** `/api/mostrador/precios` → `previewPreciosArticulos` (motor de siempre). `createPedido`
  vuelve a calcular con las mismas condiciones al grabar.
- **"Paga contado":** `bonif_pedido.contado_todo`; cálculo en pantalla `lib/pedidos/contado-mostrador.ts`.

### El pedido nunca se pierde

1. Cada cambio se guarda en el acto en la PC (`lib/pedidos/borrador-mostrador.ts`, localStorage, por usuario).
2. A los 1,5 s sube una copia a `pedidos_borradores` (`/api/mostrador/borradores`), con reintento.
3. Se borra recién cuando el pedido está creado o la persona lo descarta.

`crearPedidoMostrador` toma turno en esa tabla: si se corta la conexión al confirmar y se vuelve a
tocar, devuelve el pedido ya creado en vez de hacer otro. Sin la migración
`20261216a_pedidos_borradores.sql` la pantalla anda, con el borrador solo en la PC y **sin** esa
protección contra duplicados.

## Importar pedido: "El pedido está expresado en bultos"

`lib/pedidos/bultos-importacion.ts`. El renglón guarda siempre lo leído (`cantidadLeida`) y las unidades
se calculan desde ahí con el bulto del artículo vinculado en ese momento: por eso no se convierte dos
veces y corregir el artículo usa el bulto nuevo. Artículo sin bulto cargado: no se inventa, la
revisión pide las unidades. Sin la tilde todo sigue como antes (rige la fracción mínima).
