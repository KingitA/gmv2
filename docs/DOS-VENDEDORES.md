# Dos vendedores en un mismo cliente (Juan, 15/12/2026)

Fabián y Daniel venden juntos: **un pedido, un comprobante**, y cada artículo con su comisión a nombre de quien lo cargó.

## Reglas
1. Los dos ven el cliente, su cuenta y sus pedidos.
2. Un solo pedido: si uno lo empezó, el otro entra al mismo y ve en vivo lo cargado. Sin señal se juntan al volver.
3. Cada artículo es de quien lo cargó; la comisión también. Sin límite por rubro.
4. Mismo artículo cargado por los dos: un renglón, se suman las cantidades, comisión para cada uno por la suya.
5. Cada uno cambia o saca SOLO lo suyo. La oficina puede todo.
6. Confirma cualquiera. Lo del otro que no había subido se suma mientras el pedido se pueda modificar; si no, le queda como borrador.
7. Lo que carga la oficina es del vendedor principal, salvo que lo cambie.

## Datos (`20261215b_dos_vendedores.sql`)
- `clientes.vendedor2_id`, `pedidos.vendedor2_id` (sin FK a propósito: PostgREST se volvería ambiguo) y `vendedores_ids` (la mantiene un trigger): filtrar "los míos" con `.overlaps("vendedores_ids", ids)`, nunca más con `vendedor_id`.
- `pedidos_detalle.vendedores` = `{"<vendedor_id>": cantidad}`. `NULL` = todo del vendedor del pedido. La suma siempre es `cantidad` (trigger); si la oficina cambia la cantidad se reparte en proporción.
- `pedido_renglon_parte(detalle, vendedor, cantidad)`: fija la parte de uno con la fila tomada.
- `pedidos_equipos(movil_local_id, pedido_id, vendedor_id, confirmado_at)`: con qué id conoce cada teléfono el pedido. Solo service role.
- `pedido_compartido_turno(cliente, local_id)` / `_soltar`: turno para CREAR el pedido (evita dos si vuelven a la vez). `false` = esperar y reintentar.

## Código
- `lib/pedidos/vendedores-renglon.ts` (puro): `partesDe`, `parteDe`, `repartir`, `duenosDelRenglon`.
- `conCaptura({ ..., vendedorId })`, SOLO si el cliente es compartido: agregar/actualizar/eliminar renglón trabajan entonces con la parte de ese vendedor.
- Kardex: un renglón de los dos va en dos líneas, cada una con su vendedor y su comisión. La liquidación no cambió.
- Web `/vendedor`: en clientes compartidos se carga solo desde la app.
