# Pedido de dos vendedores en la app (v0.4.25, 15/12/2026)

Reglas del negocio y datos: `docs/DOS-VENDEDORES.md`. Esto es cómo lo resuelven el outbox y la app.
Invariantes: ningún pedido se pierde (MOBILE.md §4.2) y **ninguno pisa lo del otro**.

## Servidor (`lib/mobile/outbox/vendedor.ts`, puro en `lib/pedidos/carrito-vivo.ts`)
- `quienSoy`: solo da algo si el cliente (o el pedido) tiene `vendedor2_id`. `null` = todo como siempre: sin turno, sin `pedidos_equipos`, sin partes.
- `ubicarPedido`: id conocido → `pedidos_equipos` → `movil_local_id` → el abierto del cliente (`seSuma`) → crearlo con turno. Sin turno = error transitorio, nunca un rechazo.
- `seSuma`: los pedidos que levantan los vendedores y que este todavía no confirmó. Los que armó la oficina (mail, Excel) no.
- `conMiParte`: toda comparación (fusionar, entero, sacados, `completo`) usa solo la cantidad de este vendedor. Por eso la 0.4.22 tampoco puede sacar lo del otro.
- `condTocada` / `fusionarObs`: se aplica solo lo que este vendedor cambió respecto de `cond_base` / `obs_base`.
- `confirmado_at` se anota ANTES del cambio de estado: con el cambio de estado se entera el otro teléfono.
- Descartar y eliminar (`sacarLoMio`): sale lo propio; el pedido se elimina si no queda nada del otro ni de la oficina.

## Lo que baja al teléfono (`vistaCompartida`)
`pedidos_detalle` = solo lo propio (lo que se edita). `compartido` = `{ con, otros, confirmo, yo_confirme, se_suma }`, solo para mostrar. El cliente trae `compartido_con`.

## App
- Catálogo, carrito y detalle: "Cargó Daniel: 6", sin editar; totales "Lo tuyo" y "Pedido entero". Se refresca cada 15 s con la pantalla abierta y señal (`usePedidoCompartido`).
- El otro confirmó (`PEDIDO_TOMADO`): se sigue cargando; lo que falte se suma al tocar Confirmar.
- El depósito ya lo cerró (`PEDIDO_CERRADO`): lo que faltaba queda en el equipo y se manda como pedido nuevo, sin repetir lo que ya había entrado (`comoPedidoNuevo`).
- Abrir el pedido del otro sin tener nada propio no ata el carrito a ese pedido.

## Probar
`packages/core/test/pedido-en-vivo.test.ts` → "cliente de dos vendedores". A mano: simulador, primer cliente del listado, `POST /__mock/otro?accion=carga&sku=X&n=6` (o `confirma`, `descarta`).

## Caso borde conocido
Un pedido que ya estaba abierto cuando se comparte el cliente no tiene dueño por renglón: cuenta como del vendedor principal. Si recién después el otro se suma y el principal descarta, los renglones viejos que no volvió a tocar quedan en el pedido.
