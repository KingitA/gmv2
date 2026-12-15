# GM Vendedor — CHANGELOG

Formato: una sección por versión publicada (la agrega `npm run build:apks` con el
texto de `--notas`). Más nueva arriba.

## v0.4.25 (versionCode 34) — 2026-12-15

- Dos vendedores pueden levantar juntos el pedido de un mismo cliente: un solo pedido, cada uno ve lo del otro y cambia solo lo suyo. El pedido llega a la oficina a medida que se carga y nunca se pierde, aunque no haya señal.

## v0.4.24 (versionCode 33) — 2026-12-15

- Ningún pedido se pierde: lo que no entra queda entero en el teléfono, con el motivo y para reintentar. Descartados recuperables 15 días. Aviso cuando vuelve internet.

## v0.4.23 (versionCode 32) — 2026-12-15

- El pedido se ve en la oficina a medida que lo cargas. Sin senal queda guardado y sube solo cuando vuelve.

## v0.4.22 (versionCode 31) — 2026-12-09

- Botón − en Confirmar pedido para restar de a una fracción o bulto

## v0.4.21 (versionCode 30) — 2026-12-09

- El + suma de a una fracción (o bulto); Confirmar pedido con foto, sku y marca

## v0.4.20 (versionCode 29) — 2026-12-01

- Lista Especial: sin descuentos, sin 10 % contado y sin mercadería bonificada

## v0.4.19 (versionCode 28) — 2026-11-27

- Rendición única con todos tus códigos; el retiro se descuenta al instante; efectivo y cheques separados de lo virtual; cheques repetidos y datos faltantes marcados en rojo

## v0.4.18 (versionCode 27) — 2026-11-26

- Con el teclado abierto, los botones (Agregar al pedido, Confirmar, Guardar, Cobrar…) quedan arriba del teclado

## v0.4.17 (versionCode 26) — 2026-11-20

- Hacer sonar: el equipo se registra solo (reintenta) y suena con un sonido de alarma propio

## v0.4.16 (versionCode 25) — 2026-11-20

- Hacer sonar un equipo perdido: la oficina (o un compañero de depósito) lo hace sonar fuerte aunque la app esté cerrada; la app pide permiso de avisos

## v0.4.15 (versionCode 24) — 2026-11-19

- Condiciones de pago: deuda vencida / a vencer en Mis clientes; condición, forma de pago y código postal en la ficha y el alta; condición de pago solo este pedido

## v0.4.14 (versionCode 23) — 2026-11-18

- Prueba del botón de actualizar

## v0.4.13 (versionCode 22) — 2026-11-18

- Actualización con un botón: la app avisa en el inicio cuando hay una versión nueva y se actualiza sola (ACTUALIZAR → INSTALAR)

## v0.4.12 (versionCode 21) — 2026-11-03

- Segmentación solo este pedido también desde el panel del cliente; fracción como cantidad mínima al cargar artículos

## v0.4.11 (versionCode 20) — 2026-11-03

- Descuentos del cliente en el catálogo; lista y facturación solo este pedido (por segmento) en Confirmar pedido; ficha sin segmentos cuando no hace falta y con la lista del viajante

## v0.4.10 (versionCode 19) — 2026-11-03

- Mis Viajes: el calendario cambia de mes con las flechas

## v0.4.9 (versionCode 18) — 2026-11-03

- Mis Viajes: calendario de los viajes que programa la oficina, con chofer; cargar pedidos al viaje; ver entregas, cobros y comprobantes de cada viaje

## v0.4.8 (versionCode 17) — 2026-10-30

- La devolución se descuenta solo si se cobra su comprobante (dice contra cuál va); nombre del cliente nuevo en mayúsculas; teclado detectado aunque la app arranque con él abierto

## v0.4.7 (versionCode 16) — 2026-10-29

- Cantidad sin apretar +; catálogo limpio en cada pedido; botones de pedido terminado; el 10% contado nunca como saldo a favor (A pagar); montos con puntos de miles al escribir; el teclado no tapa los campos; sincronización frenada con la base cargada

## v0.4.6 (versionCode 15) — 2026-10-27

- Pedidos del sistema viejo con su nombre (Mis pedidos y Cobrar); el inicio descuenta los retiros sin enviar aunque la billetera no se haya descargado

## v0.4.5 (versionCode 14) — 2026-10-26

- Login con usuario o mail; checkbox 10% pago contado al cerrar el pedido con total en vivo; cuenta del pedido (reversas y pagos); plata en mano descuenta el retiro al instante; transferencias aparte, fuera de la rendición; deuda del sistema anterior en Cobrar; comisiones = comisiones ganadas

## v0.4.4 (versionCode 13) — 2026-10-26

- Comisiones: Mercadería cobrada coincide con Comisiones ganadas (sin devoluciones ni contado)

## v0.4.3 (versionCode 12) — 2026-10-23

- Devoluciones tal cual fueron facturadas (mismo valor que la NC, precio facturado bloqueado); en Cobrar el pedido muestra lo que debe y no su total; tope de reintentos del envío

## v0.4.2 (versionCode 11) — 2026-10-21

- Ficha del cliente: el saldo proyectado muestra de dónde sale (cobros sin confirmar, 10% contado, devoluciones) y dice A favor cuando corresponde

## v0.4.1 (versionCode 10) — 2026-10-21

- Rendición: propone el efectivo cobrado menos lo que retiraste (antes el retiro quedaba a tu favor si no tocabas el número)

## v0.4.0 (versionCode 9) — 2026-10-19

- Billetera en dos cajitas y retiro de la cuenta personal; 10% contado con la regla del 07/10; Resumen con el proyectado de lo guardado sin enviar; devoluciones valuadas como el servidor; descuento general y contado por pedido; condiciones por proveedor/marca; mercadería por cupo eligiendo artículos; sin precio base no se vende

## v0.3.1 (versionCode 8) — 2026-10-14

- Resumen de cuenta en Cobrar (igual al ERP); tocar un comprobante abre su PDF para compartir y se pueden compartir varios; cartel Datos al solo si hace mas de 15 min; formatos nuevos de fecha, moneda y CUIT

## v0.3.0 (versionCode 7) — 2026-10-14

- Lista y metodo por segmento a la vista; venta a cliente nuevo (comparar listas, datos al final, sin senal); ficha por segmento como el ERP; primer pedido de un cliente en revision de oficina; nunca un pedido sin lista o metodo; saldo de billetera unico; Precios agrega columnas; foto de cheques con lectura validada

## v0.2.3 (versionCode 6) — 2026-09-23

- Colores nuevos (sistema Megasur): barra azul, fondos claros, ofertas en ámbar, pendientes de enviar en lavanda. Mismas pantallas y funciones

## v0.2.2 (versionCode 5) — 2026-09-23

- Validada contra producción: el alta de un cliente se ve en la cartera al instante; la lista de artículos comprados (devoluciones) vuelve a cargar

## v0.2.1 (versionCode 4) — 2026-09-21

- Cartel cuando hace mas de 24 hs que no se actualizan los precios; un cobro rechazado por la oficina se ve en el inicio y ya no traba lo cargado despues

## v0.2.0 (versionCode 3) — 2026-09-21

- App Vendedor completa: pedidos, clientes, cobros, devoluciones, billetera, viajes y precios, funcionando sin señal
- Todas las pantallas del módulo web `/vendedor`, con las mismas funciones y reglas: inicio, billetera y comisiones, rendiciones, mis pedidos y detalle, pedido nuevo (catálogo por rubro, proveedor, novedades, ofertas y habituales; búsqueda; ficha del artículo; condiciones del pedido; carrito), clientes (listado, ficha, nuevo, cobrar, devolución), estadísticas, viajes, precios y pago
- Sin señal: el catálogo, los precios, la cartera con saldos, los pedidos y los viajes están en el equipo. El precio se calcula en el equipo con el mismo motor que factura
- El pedido a medio cargar se guarda solo en el equipo (no se pierde si se cierra la app). Al confirmarlo queda "pendiente de enviar", se puede editar o descartar, y se envía solo cuando vuelve la señal, una sola vez
- Cobros, devoluciones, altas y cambios de ficha, y viajes también se pueden cargar sin señal; lo cobrado queda reservado para no cobrarlo dos veces
- Botón atrás: siempre vuelve a la pantalla anterior (ficha de artículo, foto, panel del cliente, detalle de comisión, etc.); en el inicio minimiza la app
- Con conexión solamente: rendir, leer la foto de un cheque/transferencia, consulta BCRA, abrir PDF de facturas y remitos, crear localidades y zonas, e identificar un producto por foto (la foto del código de barras sí funciona sin señal)
- Probada en el NuStar 65-sp contra un servidor de prueba con el catálogo real (1.841 artículos): búsqueda en 53–185 ms, arranque en frío 1,1–1,3 s, botón atrás físico. Pendiente: prueba contra el sistema real (requiere publicar el servidor y aplicar la migración `20260921_mobile_vendedor.sql`)

## v0.1.1 (versionCode 2) — 2026-09-18

- Fix: la sesión guardada no se restauraba en arranque en frío sin red (prefijo del almacén seguro); lectura del Keystore con reintentos

## v0.1.0 (versionCode 1) — 2026-09-18

- Shell de la fundación móvil (sin módulos portados)

