# GM Chofer — CHANGELOG

Formato: una sección por versión publicada (la agrega `npm run build:apks` con el
texto de `--notas`). Más nueva arriba.

## v0.3.17 (versionCode 25) — 2026-12-21

- Con el viaje abierto podés cambiar o quitar artículos de una devolución ya registrada: tocá el artículo para cambiarlo, × para quitarlo.

## v0.3.16 (versionCode 24) — 2026-12-21

- Botón Cobrar en la lista del viaje. Devolver desde el pedido: deslizá, buscá o escaneá un artículo y cargá cantidad, condición y motivo. Las devoluciones quedan agrupadas arriba.

## v0.3.15 (versionCode 23) — 2026-12-14

- Inicio nuevo con Mis viajes (calendario, próximos y anteriores) y Pagos: ingresar un pago fuera de un viaje, ver la cuenta del cliente. Una sola billetera: se rinde todo junto al cerrar el viaje o, sin viaje, desde la billetera

## v0.3.14 (versionCode 20) — 2026-11-20

- Hacer sonar: el equipo se registra solo (reintenta) y suena con un sonido de alarma propio

## v0.3.13 (versionCode 19) — 2026-11-20

- Hacer sonar un equipo perdido: la oficina (o un compañero de depósito) lo hace sonar fuerte aunque la app esté cerrada; la app pide permiso de avisos

## v0.3.12 (versionCode 18) — 2026-11-19

- Condiciones de pago: freno de anticipado sin cobro (cartel + botón a Cobrar) y vencimientos en el cobro

## v0.3.11 (versionCode 17) — 2026-11-18

- Actualización con un botón: la app avisa en el inicio cuando hay una versión nueva y se actualiza sola (ACTUALIZAR → INSTALAR)

## v0.3.10 (versionCode 16) — 2026-11-03

- Resumen de cuenta de cada comprobante en el cobro (total, devoluciones, 10 %, pagos, debe)

## v0.3.9 (versionCode 15) — 2026-11-03

- Cobro más limpio; tocar el pedido abre su detalle (deslizar para devolver); tocar un comprobante abre el PDF para compartir; botón Comprobantes en la ficha

## v0.3.8 (versionCode 14) — 2026-10-30

- P2-30 monto con miles al tipear (CampoMonto de core) + ícono rojo de a cobrar en la lista del viaje; sobre main con el core nuevo (teclado, freno de sync)

## v0.3.7 (versionCode 13) — 2026-10-29

- 2da prueba de salida: pantalla del viaje simple (P2-35), cobrar no cierra la parada y Anular a la vista (P2-33), devolución contra su comprobante (P2-29), aviso de lo devuelto de más (P2-31), cliente agregado no se borra (P2-34), datos al día (P2-47/P2-32)

## v0.3.6 (versionCode 12) — 2026-10-27

- v0.3.6: C8 en presupuesto lo devuelto de más no se frena, va como sistema viejo (lo revisa la oficina)

## v0.3.5 (versionCode 11) — 2026-10-27

- v0.3.5: C7 anular el cobro de una parada NO ENTREGAR SIN COBRAR la vuelve a pendiente (también sin señal)

## v0.3.4 (versionCode 10) — 2026-10-27

- Ingreso con nombre de usuario o mail. Devolución mixta (renglones con y sin contado): el 10% se decide por renglón. Pedidos del sistema viejo se muestran como tales.

## v0.3.3 (versionCode 9) — 2026-10-26

- v0.3.3: entrega bloqueada real, tope de devolución, contado con devoluciones, un solo texto al no entregar, sin -$0,00, transferencias aparte

## v0.3.2 (versionCode 8) — 2026-10-23

- Devoluciones tal cual fue facturado: lo del pedido entra con el precio neto de SU factura (bloqueado), con IVA, percepciones e IIBB vigente, menos el 10% si fue contado; el mismo valor en la ficha, el cobro y la nota de crédito. La rendición propone solo el efectivo que todavía tenés.

## v0.3.1 (versionCode 7) — 2026-10-21

- Borrador del cobro (si la app se cierra con la cámara abierta no se pierde lo cargado), el pedido de este viaje primero y lo anterior plegado, $0 / A favor en vez de guiones, la ficha explica el saldo (cobros sin confirmar y devoluciones de otros viajes), la devolución muestra lo que vale para el cliente, el sobrante se confirma siempre, alerta de viajes sin rendir

## v0.3.0 (versionCode 6) — 2026-10-21

- Cuentas corrientes: billetera en dos cajitas (Plata del viaje / Tu cuenta), 10% contado con la regla del 07/10 (10% del total, una vez, también en pago parcial), devoluciones descontadas por su valor, saldo del cliente con fuente única y lo ya en cobro por el vendedor reservado; el cobro sincronizado no se ve dos veces; importes con formato argentino en gasto y rendición

## v0.2.2 (versionCode 5) — 2026-10-01

- Cobro conjunto: un mismo pago (por ejemplo un cheque) cubre a varios clientes, cada uno con su cuenta completa; ficha con varios pedidos del mismo cliente; hora de los cobros corregida

## v0.2.1 (versionCode 4) — 2026-09-29

- Correcciones de la revisión del dueño: cobrar cierra la parada (el cobro parcial también; anular no la reabre), 10% contado solo a lo seleccionado, el sobrante nunca rebota, devolución desde el pedido, cheque duplicado con mensaje claro, fechas dd/mm/aaaa, la X siempre quita un cheque

## v0.2.0 (versionCode 3) — 2026-09-23

- App Chofer completa: viaje descargado al equipo, cobros/devoluciones/gastos/cierre sin señal (se envían solos al volver la red), foto de cheques con lectura en segundo plano y aviso BCRA

## v0.1.1 (versionCode 2) — 2026-09-18

- Fix: la sesión guardada no se restauraba en arranque en frío sin red (prefijo del almacén seguro); lectura del Keystore con reintentos

## v0.1.0 (versionCode 1) — 2026-09-18

- Esqueleto de validación de la fundación móvil
