# Pendientes de las apps (vendedor · chofer · depósito) — traspaso 19/10/2026

Documento único para los agentes de las APK. Junta lo que quedó repartido entre `MOBILE.md`, `docs/CUENTAS-CORRIENTES-APPS.md`, `docs/FORMATOS.md`, las notas de cada sesión y el estado real de la base. El estado general del sistema está en [`docs/ESTADO-CONSOLIDADO.md`](ESTADO-CONSOLIDADO.md).

## Antes de empezar (todas las apps)

1. **Partí de `main` actualizado** (`git fetch` + rama nueva desde `origin/main`). Todas las ramas viejas (`apk-vendedor`, `apk-chofer`, `apk-deposito`, `formatos`, `cuentas-corrientes-auditoria`, …) ya están mergeadas: no sigas trabajando sobre ellas sin traer `main` primero.
2. Leé `MOBILE.md` §0, §5, §8, §14, **§20 (formatos)** y **§21 (saldo, fuente única)**, y `docs/CUENTAS-CORRIENTES-APPS.md` entero. Este documento dice *qué* falta; esos dicen *cómo*.
3. El servidor ya está en producción con todo lo de abajo. Las APK instaladas siguen andando (todo es retrocompatible), pero muestran números o reglas viejas hasta que se publique la APK nueva.
4. `npm run typecheck:movil` en verde antes de cada commit, `cd mobile && npm test` en verde, y `npm run build:apks -- --apps <app> --notas "..."` para publicar (MOBILE.md §13).
5. Nunca push a `main` sin OK explícito del dueño. Pruebas contra producción: solo datos TEST-…, con foto antes/después; nada que emita comprobantes con CAE.
6. Al terminar, **actualizá este documento** (tachá lo hecho, con fecha y versión) y el CHANGELOG de la app, en el mismo commit.

## Quién hace qué (tablero — leer ANTES de empezar cualquier tarea)

Regla del dueño (20/10): cada agente trabaja en su propia rama o carpeta (worktree); NO todos en la misma rama, porque se pisarían los cambios a medio hacer. Para no hacer dos veces lo mismo:

1. **Antes de empezar** una tarea: `git fetch` y mirar `origin/main`. Si la tarea está en la tabla de abajo con otro dueño, **no la toques**: coordiná a través del dueño (Juan).
2. **Al tomar** una tarea: anotala acá en la tabla, con tu nombre (área) y "en curso", y subí ese cambio a `main` **antes** de programar. Es un cambio de documentación solo: no necesita el OK del dueño.
3. **Al terminar**: pasala a "hecho" con la fecha y el commit, en el mismo commit del trabajo.
4. **Límites por área.** El servidor de cobros, cheques, cuentas corrientes, comisiones y billeteras (`lib/cobranzas`, `lib/cuenta-corriente`, `lib/comisiones`, `app/api/viajante/cobro`, `app/api/chofer/viaje/*/cobro`, migraciones de esos temas) es de **cuentas corrientes**. Las pantallas de cada APK (`mobile/apps/<app>`) son del agente de esa app. Si una app necesita algo del servidor de cobros, lo pide; no lo cambia.

| Tarea | Área dueña | Estado |
|---|---|---|
| Un cheque = un papel (servidor) | Cuentas corrientes | Hecho 20/10 (20ac463), migración 20261020b aplicada |
| `en_cobro` del chofer (servidor) | Cuentas corrientes | Hecho 20/10 (20ac463) |
| Cheques en verificación / anular cheque compartido | Cuentas corrientes | Hecho 20/10 (20ac463) |
| Puesta a cero y apertura | Cuentas corrientes | Instalado; se ejecuta el día del corte |
| App Vendedor v0.4.0 (dos cajitas, retiro, 10 % contado, Resumen) | App Vendedor | Hecho 20/10 (merge 78ee8a0), APK v0.4.0 |
| App Vendedor v0.4.1 (la rendición propone efectivo − retiros) y v0.4.2 (la ficha explica el proyectado, "A favor del cliente") | Cuentas corrientes (auditoría 21/10, con OK de Juan) | Hecho 21/10 (ccff0fb, 29b07c5), APK v0.4.2 instalada en el NuStar |
| V1 — Cobrar: créditos ya usados por un cobro sin rendir figuran "disponibles" (riesgo de usarlos dos veces) | Cuentas corrientes | **Hecho 21/10 en el servidor (460c095)**: el servidor no lo frenaba; ahora reserva lo tomado por cobros sin confirmar, rechaza el segundo uso y la ficha manda el disponible real. La app no necesita cambios. |
| ~~V2 — Cobrar: el renglón del pedido muestra el TOTAL del pedido y no lo que debe~~ | App Vendedor | Hecho 23/10, APK v0.4.3 |
| ~~V3 — Comisiones: "Mercadería cobrada" y "Comisiones ganadas" no coinciden~~ | App Vendedor | Hecho 26/10 (servidor en main; APK v0.4.4 compilada, sin instalar) |
| App Chofer v0.3.0 (Tu cuenta, valor de devolución, 10 % contado, formatos, verificar en_cobro y cheque único, cobrado duplicado al sincronizar, "debe" del buscador) | App Chofer | Hecho 21/10 (merge 246e87f), APK v0.3.0 instalada en el NuStar |
| App Chofer v0.3.1 (borrador del cobro, pedido del viaje primero, "$0"/"A favor", ficha explica el saldo, valor de devolución, sobrante, viajes viejos) | App Chofer | Hecho 21/10 (merge 7d62a2c), APK v0.3.1 instalada en el NuStar |
| App Depósito v0.3.0 (devolución por renglón, formatos, mercadería por cupo, **reactivar artículos dados de baja**) | App Depósito | Hecho 20/10 (rama `deposito-v030`), APK v0.3.0 |
| Tope de reintentos del outbox (O10) en `@gm/core` — **toca a las 3 apps** | App Depósito | Hecho 20/10. Vendedor y chofer lo reciben en su próxima APK sin hacer nada (ver abajo) |
| Recepción: la base rechazaba "faltante" (web y APK) | App Depósito | Hecho 20/10, migración `20261020d_recepciones_estado_faltante.sql` aplicada 21/10 y probada (la operación que fallaba 1.156 veces ahora guarda) |
| Artículos dados de baja: matching sin bajas, reactivar desde Artículos/Depósito, historial de quién | Servidor (sesión búsquedas/formatos) | Hecho 20/10 (bef0ecd + 570cc2c), migraciones `20261020_pedidos_articulo_real` y `20261020b_articulos_bajas` aplicadas |
| Devoluciones "tal cual fue facturado" — servidor, NC/REV y pantallas web | Sesión precios (con OK de Juan; toca `lib/cobranzas`) | Hecho 22/10 (rama `devoluciones-nc-exacta`, merge en main) — ver "Devoluciones tal cual facturado" abajo |
| ~~D1 — APK Vendedor con el valor de devolución nuevo~~ | App Vendedor | Hecho 23/10, APK v0.4.3 instalada en el NuStar |
| ~~D2 — APK Chofer con el valor de devolución nuevo~~ | App Chofer | Hecho 23/10, APK v0.3.2 (versionCode 8) instalada en el NuStar; falta la prueba de campo con un pedido facturado real (ver D2) |
| ~~C7 — Al anular un cobro, el servidor puede devolver `parada_reabierta: true` + `mensaje` (la parada "NO ENTREGAR SIN COBRAR" volvió a pendiente: refrescar la hoja y mostrar el mensaje) o 422 `PARADA_BLOQUEADA_ENTREGADA` con `reintentable: false` (viaje terminado: mostrar el error, no reintentar). R4 del 27/10~~ | App Chofer | **Hecho 27/10 — App Chofer v0.3.5**: aviso "volvió a pendiente" (también sin señal, con el overlay), 422 como rechazo sin reintento |
| ~~C8 — Devolución: si el artículo vino en un PRESUPUESTO, NO frenar en el celular lo que pasa de lo comprado (`topeDevolucion` en `datos/devolucion-tope`): el servidor manda el excedente al respaldo 0002-00000001 como "sistema viejo" y la oficina lo controla. Mostrar un aviso tipo "Lo que pasa de lo comprado (N) va como sistema viejo: lo revisa la oficina". En FACTURA el tope sigue igual. Regla de Juan 27/10~~ | App Chofer | **Hecho 27/10 — App Chofer v0.3.6**: `devolvible.presupuesto` en la ficha; en PRES no frena y avisa "va como sistema viejo"; en factura el tope sigue |
| D3 — Poner en 0 las devoluciones de prueba antes de producción (dato sucio) | Cuentas corrientes / oficina | Pendiente (día del corte) |
| DP1 — Cargar pedido desde depósito: servidor y ERP (handler `pedido.cargar_deposito`, origen, cola web, Facturar varios, entregado al facturar, número de pedido seguro) | Listas de precios | **Hecho y en main 05/11**; migración `20261105_pedidos_origen_numeracion.sql` aplicada |
| DP2 — CARGAR PEDIDO en la app Depósito: "Para mí" / "Para un cliente", sin precios ni lista + filtro de la cola de la app | App Depósito | **Hecho y en main 05/11**, APK v0.5.0 |
| R1 — Recepción en bultos y unidades (entrada E-30/E-36/E-37): la app dice "2 bultos × 24 u = 48 u", deja contar por bulto o por unidades sueltas y muestra los avisos del servidor al subir fotos | App Depósito | **Código hecho 16/11 en la rama `entrada-t0a-compras-recepcion` (sin APK, sin instalar)**. El servidor ya convierte bien con la APK v0.5.x instalada. Ver "App Depósito → recepción en unidades" abajo |
| R2 — Recepción (entrada E-92/E-93/E-38, Tanda 1-C): faltantes en ámbar, confirmación al finalizar, toque = cantidad, control de bultos sin perder lo cargado, fotos comprimidas + PDF + lo que leyó el sistema, aviso de sesión vencida | App Depósito | **Hecho 18/11 en la rama `entrada-t1c-deposito`, APK v0.5.6 generada SIN instalar** (la instala el orquestador, DESPUÉS de desplegar el servidor). Incluye varias hojas = un comprobante y cola sin señal de documentos. **Antes de instalarla: aplicar la migración `20261118d_recepciones_documentos_hojas.sql` y tener la rama en main.** Ver MOBILE.md §17 "v0.5.4", "v0.5.5" y "v0.5.6". **v0.5.7 (rama `entrada-t1c-hojas-archivo`, APK generada sin instalar): varias fotos desde archivo en un mismo documento** |

| AU — **Actualización con un botón** (las 3 apps): franja ACTUALIZAR en el inicio, baja el APK firmado del bucket privado, verifica sha256 y abre el instalador; `npm run publicar:apk`; ERP → Ajustes → Equipos y apps | App Vendedor (dueño de core) | **Código hecho 18/11 en la rama `apps-actualizacion`**, migración `20261117b_mobile_versiones.sql` **sin aplicar**; APKs compiladas sin instalar. Ver "Actualización con un botón" abajo |

| SE — **Hacer sonar un equipo perdido** (las 3 apps): FCM → alarma con la app cerrada; ERP Equipos y apps y app depósito "Buscar el equipo de un compañero" | App Vendedor (dueño de core) | **Código hecho 20/11 en la rama `equipos-sonar`**, migración `20261120_mobile_sonar_equipo.sql` **sin aplicar**; falta `FIREBASE_SERVICE_ACCOUNT_JSON` en Vercel y `mobile/firebase/google-services.json` para compilar. MOBILE.md §13 "Hacer sonar un equipo" |

| TK — **Botones tapados por el teclado** (Juan 26/11, S24 FE y NuStar): adjustResize en las 3 apps + en core lo fijo abajo y las hojas suben con `--gm-teclado`; pie de Pantalla (vendedor/chofer) arriba del teclado | App Vendedor (dueño de core) | **Hecho 26/11 en la rama `vendedor-teclado`**, APK vendedor compilada sin instalar ni publicar. Chofer y depósito lo reciben en su próxima APK |
| RU — **Rendición única del vendedor** (rendición real de Freije 27/11): una rendición por usuario con todos sus códigos y el retiro descontado; retiro descontado al instante en la billetera; "Enviar rendición"; físico (efectivo + cheques en papel) separado de lo virtual (transferencias + echeqs); cheques repetidos (mismo número y banco normalizado) rechazados en el cobro y en el servidor; campos faltantes en rojo | App Vendedor | **Hecho 27/11 en la rama `vendedor-rendicion-unica`**, SQL `20261127f_rendicion_unica_vendedor.sql` (rendicion_crear v6) y `20261127g_kardex_comision_vendedor_idx.sql` (índice CONCURRENTLY, correrlo solo) **sin aplicar**; APK vendedor compilada sin instalar ni publicar. Ver "Rendición única" abajo |
| CH — **Chofer: inicio nuevo, Mis viajes y Pagos fuera de un viaje** (Juan 14/12): calendario, viajes próximos y anteriores, cobro sin viaje con resumen de cuenta y una sola billetera que se rinde toda junta | App Chofer | **Código hecho 14/12 en la rama `chofer-inicio-pagos`**, v0.3.15, sin migraciones, sin pasar a main ni publicar (primero el servidor, después la APK) (MOBILE.md §19) |
| CD — **Chofer: devolver desde el pedido** (Juan 21/12): Cobrar en la lista del viaje, modal de devolución, buscar/escanear cualquier artículo (mercadería vieja, también dados de baja) y devoluciones agrupadas arriba | App Chofer | **En main y publicada 21/12** (OK de Juan), v0.3.16, sin migraciones (MOBILE.md §19) |
| CE — **Chofer: cambiar o quitar una devolución ya registrada** con el viaje abierto (Juan 21/12) | App Chofer | **Código hecho 21/12 en la rama `chofer-devolucion-editar`**, v0.3.17, sin migraciones, sin pasar a main ni publicar. Primero servidor, después APK. Las altas de oficina (`/api/devoluciones`) y mostrador numeran contando filas: chocan si alguien borró una devolución (ya pasaba) |

## Versiones instaladas hoy

| App | APK instalada | Fecha | Cambios del servidor que todavía no tiene |
|---|---|---|---|
| Vendedor | v0.4.3 (versionCode 12) | 23/10 | — |
| Chofer | v0.3.2 (versionCode 8) | 23/10 | — |
| Depósito | v0.3.0 (versionCode 8) | 20/10 | — |

---

## Actualización con un botón (las 3 apps) — 18/11/2026, rama `apps-actualizacion`

Detalle en MOBILE.md §13 → "Actualización desde la app".

- **Para que funcione hace falta, en este orden:** (1) aplicar `supabase/migrations/20261117b_mobile_versiones.sql`; (2) mergear a main y esperar el deploy; (3) instalar UNA vez por adb las APK de esta rama (son las primeras que saben preguntar); (4) de ahí en más, `npm run publicar:apk -- --app <app>` y los equipos se actualizan solos.
- **Cada agente de app**: después de compilar con `build:apks`, decidir si se publica (`publicar:apk`, con `--obligatoria` si la app vieja ya no sirve contra el servidor). Compilar no publica.
- **Primera vez en cada equipo**: Android pide el permiso "instalar apps desconocidas" para esa app; la franja explica "Tocá PERMITIR y volvé".
- Depósito ahora depende de `@gm/capacitor-archivos` (antes no lo usaba).

---

## App Vendedor → v0.4.0 HECHA (20/10/2026, instalada en el NuStar)

Todo lo que estaba pendiente quedó en la v0.4.0 (detalle en MOBILE.md §18, "v0.4.0"): 10 % contado con la regla del 07/10, fila del proyectado en Resumen, devolución sin enviar valuada como el servidor, billetera en dos cajitas, pantalla de retiro (`retiro.registrar`), "Para retirar" en Comisiones, y los precios pendientes del 06/10 (descuento general y contado por pedido, condiciones por proveedor/marca, mercadería por cupo eligiendo artículos, "sin precio base, sin precio" también en el servidor). Un cheque = un papel: verificado, la app no lo duplica sin señal.

~~**Queda para probar en la calle:** un retiro real con la cuenta personal vinculada, y un pedido con cupo de mercadería hasta el picking.~~ **Probado por Juan (26/10).**

## App Vendedor → v0.4.1 y v0.4.2 HECHAS (21/10/2026, auditoría de cuentas corrientes, instalada v0.4.2 en el NuStar)

Las hizo la sesión de cuentas corrientes con el OK de Juan (tocan `mobile/apps/vendedor`): **el agente de la app Vendedor parte de este estado** (`version.json` en 0.4.2 / versionCode 11).

- **v0.4.1** — `pantallas/Rendiciones.tsx` + `datos/billetera.ts` (`efectivoARendir`): la rendición propone *efectivo cobrado − retiros sin rendir* y lo explica ("Cobraste $X − retiraste $Y = llevás $Z"); el aviso de faltan/sobran mide contra eso. Antes, rindiendo sin tocar el número, el retiro quedaba "a su favor". El servidor (`/api/vendedor/pagos-pendientes`) devuelve `retiros_sin_rendir`. Test en `packages/core/test/vendedor-040.test.ts`.
- **v0.4.2** — `pantallas/clientes/ClienteFicha.tsx` (`DesgloseProyectado`): debajo del saldo proyectado, la cuenta línea por línea (real − cobros sin confirmar − 10 % contado y otros al confirmar − devoluciones en proceso = proyectado) y "A favor del cliente" cuando es negativo.

### Pendientes encontrados el 21/10 (ver tabla de arriba)

0. **NuStar — pantalla blanca al reabrir una app cerrada a la fuerza** (visto 2 veces el 21/10 con la app Vendedor, después de `am force-stop`): logcat `cr_ChildProcessConn: Failed to establish the service connection`; WebView 155.0.8059.43 y Chrome 155.0.8059.79. Se arregla reiniciando el equipo. No es código de la app; conviene actualizar el WebView desde Play Store y probar si se repite al deslizar la app desde Recientes (lo que hace un usuario).

1. ~~**V1 — créditos usados dos veces.**~~ **Resuelto en el servidor 21/10 (460c095)** — la app ya recibe el disponible real; queda el texto original como referencia: En Cobrar, URQUIZA muestra disponibles el a cuenta de $14.011,02 y el anticipo de $170.019, que ya usa el cobro de $122.000 del 14/10 todavía sin rendir (marca `[CREDITOS:…]`). Hace falta que el servidor descuente de cada crédito lo que tienen tomado los cobros pendientes (como `en_cobro` hace con los comprobantes) y que la app lo muestre. Primero confirmar si el servidor ya rechaza el segundo uso.
2. ~~**V2 — total del pedido vs. lo que debe.**~~ **Hecho 23/10 (v0.4.3):** si el pedido tiene comprobantes, el número grande es lo que debe (suma de sus saldos) y abajo chico "debe · de $total"; el título ya no se corta. El renglón del pedido #001454 dice $8.646.266,97 (total) y el cliente debe $155.005,43 de ese pedido; se ve recién abriendo la flechita. Mostrar "debe $X" como número principal y el total chico.
3. ~~**V3 — comisiones.**~~ **Hecho 26/10:** con la cuenta personal vinculada, "Mercadería cobrada" sale de los renglones `comision` de la cuenta (`comisionGanadaPorComprobante`, `lib/cuenta-corriente/cuenta-personal.ts`), agrupados por pedido; el detalle por comprobante también. La lista suma exactamente "Comisiones ganadas" y ya descuenta devoluciones y contado (muestra "pactada $X − devoluciones/contado"). Validado en solo lectura: 001939 = $51.175,19 (antes $65.822,31), 001941 = $14.254,52, total $65.429,71 = Comisiones ganadas. Sin cuenta vinculada sigue el cálculo viejo. Lo del servidor ya rige con la APK instalada; la APK v0.4.4 agrega los textos.

## App Chofer → v0.3.0 HECHA (21/10/2026, merge 246e87f, instalada en el NuStar)

Detalle en MOBILE.md §19 "v0.3.0". Todo lo que estaba pendiente:

1. ~~Riesgo de cobro doble~~ **Resuelto en el servidor (20/10)**; la app lo descuenta en `saldoCobrable`. Queda verificarlo en el equipo con un comprobante que el vendedor tenga en cobro.
2. ~~"Neto a cobrar" y `resumenCuenta` con el bruto~~ **Hecho**: `valor_cobro` en ficha, selector y total; devolución local con `valor_estimado` (misma regla que el servidor).
3. ~~10 % contado regla vieja~~ **Hecho**: `nc_contado` desde `cargarCuentaCobro` + `ncContadoDe` en la app (10 % del total, una vez, también en pago parcial).
4. ~~Formatos §20~~ **Hecho**: solo faltaban el importe del gasto y el efectivo de la rendición (`MontoInput`). El aviso de CUIT repetido no aplica al chofer.
5. ~~Billetera etapa 3~~ **Hecho**: "💵 Plata del viaje" + "👤 Tu cuenta" (`cuenta_personal`).
6. ~~Un cheque = un papel~~ **Verificado**: la hoja, la billetera y el overlay cuentan el cheque una vez; el servidor quita el sufijo " (2)" al vincular las piezas.
7. ~~Menores de la pasada final~~ **Hechos**: cobrado duplicado al sincronizar (dedup por `idempotency_key` en hoja, ficha y billetera) y "debe" del buscador (parche de `chofer_clientes` tras cobrar/anular). "Reintenta 3 veces" no era de la app (422 definitivo; eran cortes de señal).
8. Nuevo: al rendir, aviso de que las devoluciones del viaje quedan esperando depósito.

**Probado en el equipo (21/10, TEST-CHOFER4, todo con presupuestos):** cobro parcial con 10 %, devolución a valor (−10 %), `en_cobro` de un cobro de oficina, cobro conjunto con un cheque real (una fila en cartera), sin duplicado al sincronizar, dos cajitas con la cuenta personal real. Detalle y **análisis de uso con 8 cambios propuestos** en MOBILE.md §19 "Pasada guionada 21/10".

**v0.3.1 HECHA (21/10, merge 7d62a2c, APK instalada en el NuStar):** borrador del cobro (Android mató la app con la cámara abierta), lo de este viaje primero y lo viejo plegado, "$0" / "A favor" en vez de guiones, la ficha explica el saldo (cobros sin confirmar y devoluciones de otros viajes), valor final de la devolución en su pantalla, "atrás" tras el teclado, confirmación del sobrante siempre, alerta de viajes viejos sin rendir, texto del candado. Detalle en MOBILE.md §19 "v0.3.1".

## App Depósito → v0.3.0 HECHA (20/10/2026, instalada en el NuStar)

Detalle en MOBILE.md §17 "v0.3.0".

1. ~~Revisión de devoluciones por renglón~~ **Hecho**: sin pantalla nueva (pedido del dueño): la tarjeta queda igual y un **✏️ Editar** despliega aceptar/rechazar, cantidad aceptada y motivo. Operación `devolucion.revisar` → `revisarDevolucion`; `devolucion.recibir` sigue para APKs viejas; el 409 `devolucion_no_pendiente` se trata como hecha.
2. ~~Formatos §20~~ **Ya estaba en el código** (Cola, Recepción, Artículos y Cantidad usan `@gm/formato`, control automático en 0); solo faltaba compilar.
3. ~~Mercadería por cupo~~ **Hecho**: `calcularBonificadosPorCupo` si el pedido tiene cupos, regla vieja si no. La réplica `deposito_pedidos` pasa a `version: 2` con `bonif_merc_origen` / `bonif_merc_pct`.
4. ~~Pedidos de empleados~~ **Verificado en el código**: filtro en `lib/deposito/cola.ts` y `lib/mobile/sync/deposito.ts`.
5. Pendientes del mes de prueba (MOBILE.md §17): pantalla de fotos de recepción con documentos reales, devoluciones con el flujo real del chofer (ahora con revisión por renglón), gestos con el dedo. (Los dos detalles visuales —lista chica con el teclado abierto en Buscar y "⇪ N sin enviar" partido en dos líneas— quedaron resueltos el 26/10 en la v0.3.1, ver abajo.)
6. **Reactivar artículos dados de baja (20/10/2026)** — va en la v0.3.0; falta probarlo en el equipo con un código real dado de baja. Regla del dueño: si se escanea o tipea un código (SKU con o sin ceros, EAN, bulto) que no está entre los activos pero es de un artículo **dado de baja**, la app dice "Este artículo está dado de baja: <SKU> <descripción>. ¿Reactivarlo?" y lo reactiva, registrando quién.
   - Servidor: `GET /api/mobile/deposito/articulo-baja?codigo=` (online, `requireMobile`) y operación de outbox `articulo.reactivar { articulo_id }` (`lib/mobile/outbox/deposito.ts`, idempotente; usa `cambiarEstadoArticulos(…, "app_deposito")` de `lib/articulos/estado.ts`). El historial (`articulos_estado_historial`) guarda usuario, fecha y origen.
   - App: `pantallas/comunes/DadoDeBaja.tsx` (hoja `?ver=baja`), usada en Artículos, Recepción y Devoluciones. Sin señal: "no se encontró (sin señal no se puede ver si está dado de baja)". El artículo reaparece al sincronizar (sin overlay optimista).
   - Ya publicado en la APK v0.3.0 (instalada el 20/10). Falta solo probarlo en el NuStar con un código real dado de baja (escanearlo, reactivar, ver que aparezca). Detalle en MOBILE.md §17 "Artículo dado de baja".
9. **v0.3.1 lista, SIN instalar (26/10, a pedido del dueño):** los dos detalles visuales del punto 5. El APK está compilado (`dist-apks/deposito-v0.3.1.apk` en la carpeta `gmv2-deposito`); se publica junto con los próximos cambios en una sola versión. Si hay que recompilar con más cambios, `--bump none` mantiene el nombre (el versionCode sube igual).
7. ~~Base de datos~~ **Hecho 21/10**: el dueño aplicó `20261020d_recepciones_estado_faltante.sql` y `20260827_picking_preparadores.sql`. Probado con la misma función del servidor: RESIDUO VAIVEN → faltante se guardó (primera línea `faltante` de la historia). Recepciones de prueba de OC-000007 y OC-000008 **canceladas** (estaban abiertas desde julio/agosto por este bug); foto antes/después IDÉNTICA en las 18 tablas, stock de los 3.292 artículos y numeración.
8. **Cola del NuStar limpiada (20/10, con OK del dueño):** se sacaron 3 operaciones del 18–22/09 que nunca iban a entrar (2 recepciones "faltante" y "Abrir pedido 001576", que habría pasado ese pedido de `impreso` a `en_preparacion` un mes tarde).

## Devoluciones tal cual facturado (22/10/2026) → D1 (Vendedor) y D2 (Chofer)

**Regla del dueño (21/10/2026):** la NC/REV de una devolución sale **tal cual se facturó** esa mercadería, ni un centavo más ni uno menos, y **todas** las pantallas muestran el mismo número (web vendedor, web chofer, APK vendedor, APK chofer, cobro y emisión). Ejemplo del dueño: artículo a $100 neto + 21 % IVA + 3 % percepción IVA + 3 % IIBB − 10 % contado → 10 unidades = **$1.143** (900 + 189 + 27 + 27).

### Qué estaba mal (auditoría 21/10)

1. La NC recalculaba la percepción IVA sobre la devolución con el mínimo de $3.000: una devolución chica de una factura grande salía **sin** percepción IVA ($1.116 en vez de $1.143).
2. La NC calculaba el IVA como 21 % del neto y la factura lo calcula por renglón: diferencias de centavos (hasta $1,06 en facturas reales; en una NC grande, más).
3. Chofer, artículo del pedido que entrega: entraba con el precio **con IVA** y sin factura asociada → en pantalla $1.210 y la NC le volvía a sumar IVA y percepciones (**doble IVA**).
4. Cada pantalla mostraba otro número: vendedor web $1.000 (neto), APK vendedor y chofer $1.089 (sin percepciones), cobro $1.116.

### Reglas (decididas por Juan)

- **Valor por renglón** (`lib/cobranzas/valor-devolucion.ts` → `valorDevolucionConOrigen`, función ÚNICA): neto del renglón facturado × cantidad; IVA = IVA por unidad que llevó ese renglón (sin renglón: 21 % del neto); **percepción IVA 3 % si el comprobante de origen la llevó** (aunque la devolución sea chica; en comprobantes del sistema, la que efectivamente llevó; en importados, si su neto supera $100.000), y si no la llevó, no va; **IIBB a la alícuota VIGENTE** del cliente el día de la NC; −10 % si ese comprobante fue cobrado contado.
- **A qué comprobante se asocia cada renglón** (`lib/cobranzas/origen-devolucion.ts`):
  1. lo del pedido que entrega el chofer → el comprobante de **ese pedido**;
  2. si el artículo está en un comprobante del sistema → el último; **precio bloqueado** (no se edita);
  3. si no (comprobantes importados del sistema viejo, que solo tienen número, tipo y fecha, o artículo nunca facturado) → el comprobante **más reciente** del cliente del tipo que corresponde según cómo va hoy ese artículo **para ese cliente**. Si el cliente lleva todo facturado es **NC A aunque el artículo tenga iva_ventas 0**. Precio neto actual, editable. (Es una "trampa" aceptada por Juan: no hay forma de saber en qué factura vieja estaba.)
- **NC A/B o REV:** lo facturado con factura → NC A/B; lo de presupuesto → REV. Una devolución mixta emite **las dos**; si falla a la mitad, al reintentar se emite solo la parte que falta.
- **El servidor manda:** las 4 rutas de alta (`/api/devoluciones`, `/api/viajante/devolucion`, `/api/chofer/viaje/[id]/devolucion`, `/api/mostrador/devolucion`) pasan por `prepararRenglonesDevolucion`: asocian el comprobante y guardan el precio facturado aunque una APK vieja mande otro (si manda el precio con IVA de algo que va por factura, lo pasa al neto).

### Qué está hecho (servidor y web, en main)

- `lib/cobranzas/valor-devolucion.ts`: `valorDevolucionConOrigen`, `elegirOrigenDevolucion`, `origenDesdeComprado`, tipos `OrigenDevolucion` y `ContextoDevolucion` (isomórfico: lo usan las apps vía `@gm/vendedor`).
- `lib/cobranzas/origen-devolucion.ts` (nuevo): origen de comprados, contexto del cliente (IIBB vigente + comprobante fiscal y presupuesto más recientes), resolución por artículo y por renglón guardado.
- `lib/cobranzas/valorar-devoluciones.ts`: valuación por renglón con su origen (la usan ficha del vendedor, chofer, cobros, saldo y la NC).
- `/api/comprobantes-venta/generar-nc-reversa`: emite con los importes de la regla (NC + REV si es mixta), kardex y PDF con los mismos números.
- `/api/chofer/articulo/precio-historico` (acepta `pedidoId`): devuelve `precio`, `origen` y `alicuota_iibb`. `/api/vendedor/cliente/[id]/comprados` devuelve `contexto`.
- Réplicas: `vendedor_cc` y `chofer_viaje_clientes` traen `comprados` con los campos de origen (`fiscal`, `percepcion_iva`, `exacto`, `precio`, `iva_unitario`) y `contexto_devolucion`. Son campos nuevos y opcionales: las APK instaladas los ignoran.
- Web: `/vendedor/clientes/[id]/devolucion` y la ficha del chofer web (`/chofer/[viajeId]/cliente/[clienteId]`) muestran el valor final y bloquean el precio facturado.
- Tests: `packages/core/test/valor-devolucion.test.ts` (caso $1.143, percepción en NC chica, IVA del renglón, mixta, asociación, réplica vieja). 361/361.
- **Validado en solo lectura** con las FA 0007-00000001…05 y PRES 0001-00000017/18: devolver todo da el total facturado al centavo (la 0007-00000003 difiere solo en el IIBB: el cliente es de Buenos Aires y hoy es 0 %, regla del IIBB vigente).

### D1 — App Vendedor (agente de la app Vendedor) — HECHO 23/10, v0.4.3

Revisado el código de 188385d (misma función que la NC, precio facturado bloqueado, `valor_estimado` = total que se ve). Probado con el mock (FA $1.500 neto → $1.815). ~~Queda para la calle: comparar con la NC que emite la oficina en un caso real.~~ **Probado por Juan (26/10).**


El código **ya está** en `mobile/apps/vendedor` (commit 188385d): `pantallas/clientes/Devolucion.tsx` (cada ítem guarda `origen_comp`; lo facturado se muestra sin poder editar el precio; "Precio unitario neto/final"; el total es `valorDevolucionConOrigen` con `contexto_devolucion.alicuota_iibb`; desde el catálogo entra con el neto del motor y `elegirOrigenDevolucion`) y `datasets.ts` (tipos). Falta:
1. Subir versión (`version.json` 0.4.3) y CHANGELOG.
2. Probar en el NuStar: devolución de algo facturado contado (precio bloqueado, total con IVA + percepciones − 10 %), algo nunca facturado de un cliente "todo factura" (precio neto, editable), y que el valor coincida con la NC que emite oficina.
3. `npm run build:apks -- --apps vendedor --notas "..."`, instalar y tachar D1.

### D2 — App Chofer (agente de la app Chofer) — HECHO 23/10, v0.3.2

Compilada e instalada en el NuStar (versionCode 8), abre en línea y sincroniza. Probado contra el mock el camino de respaldo (sin origen del servidor: el renglón del pedido entra al neto y el valor suma el IVA). **Queda para la calle, con un viaje real:** devolver algo del pedido que se entrega (factura A: precio neto bloqueado, total con IVA + percepciones), algo de mercadería vieja, y sin señal; el valor tiene que ser el mismo en la ficha, en el cobro y en la NC. Incluye también el arreglo del servidor del 21/10 (la rendición propone solo el efectivo que el chofer todavía tiene).

El código **ya estaba** en `mobile/apps/chofer` (commit 188385d): `pantallas/Devolucion.tsx` (`resolverItem`: con señal pregunta al ERP con el `pedidoId` del viaje; sin señal usa `comprados`; lo del pedido ya no entra con el precio con IVA; precio facturado bloqueado; muestra el comprobante asociado), `datos/cuenta-cobro.ts` (`valorEstimadoDevolucion` con origen + alícuota) y `datasets.ts`. Falta:
1. Subir versión (`version.json` 0.3.2) y CHANGELOG.
2. Probar en el NuStar: devolver algo **del pedido que se entrega** (factura A: precio neto bloqueado, total con IVA + percepciones), algo de mercadería vieja, y sin señal. El valor tiene que ser el mismo en la ficha, en el cobro y en la NC.
3. `npm run build:apks -- --apps chofer --notas "..."`, instalar y tachar D2.

### D3 — Antes de producción

Las devoluciones que hay hoy en la base son de prueba y están rotas (precios con IVA, sin factura asociada): **no usarlas de ejemplo**. Se ponen en 0 el día del corte.

### Para los agentes de Vendedor y Chofer: tope de reintentos (O10) en `@gm/core`

Cambió `mobile/packages/core/src/sync/outbox.ts` (compartido). No hay que tocar nada en las pantallas; entra solo con la próxima APK. Qué cambia: una operación que el servidor rechaza con **5xx** 30 veces **y** durante más de 24 h pasa a "rechazado" (el usuario la ve y la descarta) en vez de frenar la fila para siempre; y ya con 30 fallos, el `forzar` del sondeo respeta el backoff (antes reenviaba cada 15 s). Los cortes de red **no** cuentan: nunca se rechaza trabajo hecho sin señal. Si una pantalla filtra rechazados por `tipo`, el mensaje nuevo empieza con "El servidor no pudo aplicarla…". MOBILE.md §4.2, O10.

---

## App Depósito → v0.5.0 CARGAR PEDIDO (05/11/2026, rama `deposito-cargar`, sin instalar)

Pedido NUEVO armado desde el depósito (no es picking). Inicio → tarjeta **CARGAR PEDIDO** → **PARA MÍ** (cuenta personal del usuario logueado; la resuelve el servidor) o **PARA UN CLIENTE** (buscador por código o nombre; cada resultado y el cliente fijo arriba muestran nombre, código, localidad y dirección). Se escanea o busca el artículo, se escribe la cantidad (arranca vacía), se cambia o se saca. **No se muestran ni eligen precios, lista ni método.**

**Contrato con el servidor (lo implementa Listas de precios):**
- Outbox `pedido.cargar_deposito`, payload `{ local_id, modo: "propio" | "cliente", cliente_id?, items: [{ articulo_id, cantidad }], observaciones? }` (`local_id` = id lógico: reenviar no duplica).
- OK: `{ pedido_id, numero_pedido, cliente_nombre }` → cartel "Pedido finalizado, las facturas se envían luego desde oficina" con el número.
- Rechazo (4xx con mensaje): la app lo muestra **tal cual** y deja el pedido abierto para corregirlo con el mismo `local_id` (`sin_cuenta_personal`, `sin_precio` — el mensaje tiene que nombrar los artículos —, `cliente_inactivo`, `articulo_dado_de_baja`, `sin_items`).
- Al cerrar, la app manda el outbox enseguida y espera. Sin señal (o 5xx): "el pedido quedó guardado y se envía solo cuando vuelva"; el resultado aparece después en "Cargar pedido" (pendiente / rechazado con "Corregir" / "Cargados hoy" con el número).
- Cola de picking: `lib/mobile/sync/deposito.ts` excluye los pedidos con `pedidos.origen` en `deposito_propio` / `deposito_cliente` (tolera que la columna no exista todavía). **Listas: si la columna se llama distinto, avisar** (`ORIGENES_CARGA_DEPOSITO`).
- Dataset nuevo `deposito_clientes` (clientes activos sin las cuentas de empleado: id, código, nombre, localidad, dirección).
- El borrador vive en el equipo (localStorage por usuario): atrás, cerrar la app o cambiar de pantalla no lo pierden.

## Servidor — arreglos que afectan a las apps (los hace quien tenga el OK)

| # | Arreglo | Apps | Detalle |
|---|---|---|---|
| 1 | ~~Un cheque = un papel~~ **Hecho 20/10** | Chofer y vendedor | `lib/cobranzas/cheque-compartido.ts`: una fila en cartera por el total, cada cliente vinculado. Si rebota, la ND va entera a quien lo entregó. Migración `20261020b_cheques_un_papel.sql`. |
| 2 | ~~`en_cobro` en la cuenta de cobro del chofer~~ **Hecho 20/10** | Chofer | `lib/cobranzas/en-cobro.ts` (fórmula única con el vendedor). La APK actual ya lo usa. |
| 3 | ~~Cheques de cobros pendientes en cartera / anular cheque compartido~~ **Hecho 20/10** | Chofer y vendedor | Estado EN_VERIFICACION hasta confirmar el cobro; un cheque compartido no se anula mientras otro cliente lo use. |
| 4 | Pantalla admin de `mobile_dispositivos` (revocar equipo) y `mobile_alertas_integridad` | Las 3 | MOBILE.md §10. |
| 6 | ~~Recepción: la base rechazaba `estado_linea = 'faltante'`~~ **Hecho 20/10** | Depósito (web y APK) | La regla vieja de `recepciones_items` no aceptaba `faltante`; la web decía "Marcado como faltante" sin guardar. Migración `20261020d_recepciones_estado_faltante.sql` (aplicada 21/10) y la web ahora avisa si no se guardó. |
| 5 | ~~Artículos dados de baja en matching e importaciones~~ **Hecho 20/10** | Las 3 (sin APK, salvo depósito) | Importación de pedidos (el "062216" dado de baja tapaba al "62216"), listas de precios (mail y Excel), facturas/recepciones de proveedor, OC, vincular a mano, chat de IA y búsqueda por IA (`match_articulos` filtra activos en la base): **solo activos**. Excel de artículos con SKU dado de baja: se actualiza sin reactivar y avisa. Búsqueda por foto del vendedor por EAN corregida (servidor). |

## Lo que NO hay que rehacer (ya está resuelto)

- Foto de cheques + OCR + BCRA en vendedor: va desde v0.3.0.
- Bug de `cobranza_anular` que anulaba el 10 % de otro pago: corregido en la v7 (01/10).
- Migraciones de las apps (`20260918`, `20260919`, `20260921`), formatos, códigos, en_revisión y cuentas corrientes 1 a 3: **aplicadas**.
- La rama local `apk-deposito` con "CAJA: sobrante en el cobro": ya está en `main` (8c7d3f1).
- **Artículos dados de baja (20/10):** las réplicas de las 3 apps ya traen solo activos (en el delta un artículo dado de baja llega como borrado), y el matching del servidor ya los excluye. **No** agregar filtros propios ni "reactivar" en vendedor/chofer: reactivar es solo desde `/articulos`, el depósito web y la app Depósito, siempre por `cambiarEstadoArticulos` (registra quién). Migraciones `20261020_pedidos_articulo_real` y `20261020b_articulos_bajas`: **aplicadas**.

## Cargar pedido desde depósito (05/11/2026) → DP1 (servidor, hecho) y DP2 (App Depósito)

Decidido por Juan. En la app de depósito, un botón **CARGAR PEDIDO** con dos modos:
- **Para mí:** el empleado logueado escanea artículos y cantidades, y el pedido va a **su cuenta personal**: la ficha de cliente con `clientes.empleado_usuario_id` = su usuario.
- **Para un cliente:** el cliente se armó la mercadería solo; el empleado busca el cliente, escanea y cierra.

En la app **no se elige lista, método ni precio**: todo sale de la ficha del cliente (createPedido, precios vigentes al recibirlo). La oficina lo edita después desde el ERP.

### Qué hace el servidor (DP1, rama `listas-deposito`)
- El pedido nace **"pendiente"** con `pedidos.origen` = `deposito_propio` / `deposito_cliente`, `condicion_entrega = retira_mostrador` y la etiqueta **"Cargado en depósito"** en el listado y en la ficha del pedido del ERP. Se edita como cualquier pedido pendiente.
- **No va a la cola de preparación.** Filtro web: `lib/deposito/cola.ts`. El filtro de la app (`lib/mobile/sync/deposito.ts`) lo hace el agente Depósito (DP2), con `esCargadoEnDeposito` de `lib/pedidos/origen-deposito.ts`.
- **"Facturar varios"** lo toma estando en "pendiente" (`facturableEnLote`). Al facturar pasa **directo a "entregado"**, sin remito ni cobro en mostrador. El stock baja y la deuda va a la cuenta corriente, como siempre.
- Comisión del vendedor del cliente: la de cualquier pedido. No aplica la revisión del primer pedido (`en_revision`).
- **Número de pedido seguro** para todas las puertas: `pedido_numero_reservar()` en la base (secuencia atómica, arranca después del más alto, saltea los usados). Sin la migración, cae al cálculo viejo.

### Contrato con la app (DP2)
- Outbox `pedido.cargar_deposito`, roles `["deposito"]` (admin también).
- Payload: `{ local_id: uuid, modo: "propio" | "cliente", cliente_id?: uuid (solo en modo cliente), items: [{ articulo_id: uuid, cantidad: number }], observaciones?: string }`.
- El mismo artículo dos veces se suma en un renglón.
- Idempotente por `local_id`: un reintento devuelve el mismo pedido con `ya_existia: true`.
- OK: `resultado = { pedido_id, numero_pedido, cliente_nombre }`.
- Rechazos (422, `estado: "rechazado"`): mostrar `error` tal cual. `codigo`:
  - `sin_cuenta_personal`: "Tu usuario no tiene cuenta personal. Pedile a la oficina que la vincule en Personal."
  - `sin_precio`, con `datos.articulos: [{ articulo_id, descripcion }]`.
  - `articulo_dado_de_baja`, con `datos.articulos`.
  - `cliente_inactivo`.
  - `sin_items`.
- Novedad del outbox: un `RechazoNegocio` puede traer `datos` (también al repetir una clave ya rechazada).

## App Depósito → recepción en unidades (16/11/2026, entrada E-30) — falta generar la APK

Viene de la prueba integral de entrada (`docs/PRUEBA-INTEGRAL-ENTRADA.md`, Tanda 0-A). Dato real: OC-000010, 2 bultos de 24 u, el operario contó "2" y el stock subió 2.

**Qué hace el servidor (ya vale para la APK instalada, v0.5.x):**

- `recepcion.item` sin `unidad` (APK viejas, web): lo contado está en la unidad de la línea de la OC (bulto si la OC se pidió por bulto, que es el número que esa pantalla muestra); fuera de la OC = unidades. Al finalizar, `finalizarRecepcion` multiplica por `articulos.unidades_por_bulto` y suma **unidades** al stock, kardex y movimientos.
- `recepcion.item` con `unidad: "bulto" | "unidad"` (app nueva): cuenta en lo que eligió el operario. Hace falta la migración `20261116a_recepcion_unidades.sql` para guardar una unidad distinta de la de la OC; sin ella el servidor rechaza ese conteo con un mensaje claro (409 `unidad_no_disponible`).
- Dataset `deposito_recepciones`: cada renglón de `ordenes_compra_detalle` trae `tipo_cantidad`, y cada `recepciones_items` trae `unidad_conteo` (con la migración). Campos nuevos, aditivos.
- `POST /api/recepciones/[id]/ocr`: puede devolver `aviso` (texto para el operario) y `no_leido: true` (la foto quedó adjunta pero la IA no la pudo leer: no hay comprobante). Un comprobante que ya estaba cargado vuelve como **409** con el mensaje (la APK vieja ya lo muestra como error).

**Qué cambia en la app (código en la rama, `mobile/apps/deposito`):**

- Lista y búsqueda: "2 bultos · × 24 = 48 u" en vez de "2 esperadas"; lo contado muestra su equivalente en unidades.
- Cantidad: botones "Bultos (× 24 u)" / "Unidades sueltas"; debajo del campo, "2 bultos × 24 u = 48 u → suman 48 unidades al stock". Si el artículo no tiene unidades por bulto, aviso en rojo (contarlo por unidades o cargar el dato en Modificar artículos).
- Documentos: muestra el aviso del servidor y la etiqueta "NO LEÍDO".
- Regla compartida con el servidor: `lib/deposito/unidades.ts` (alias `@gm/deposito`). Tests: `deposito-unidades.test.ts`.

**Para publicar:** `cd mobile && npm run build:apks -- --apps deposito --notas "Recepcion: bultos y unidades claros; lo contado se ve en unidades; avisos al subir fotos"` (queda v0.5.2) e instalar encima en el NuStar. Aplicar antes la migración `20261116a`.

**Mientras tanto (APK v0.5.x instalada):** la pantalla sigue diciendo "2 esperadas / u". El operario tiene que contar en lo mismo que pide la OC (bultos si la OC está en bultos): el servidor convierte. Si cuenta unidades sueltas en una línea por bulto, el stock queda multiplicado: por eso conviene publicar esta APK antes de volver a recibir mercadería.

## App Depósito → recepción parcial (17/11/2026, entrada E-39/E-92) — sin cambios en la app

> **Pendiente para la próxima APK (17/11, revisión de la rama):** el servidor abre la entrega siguiente de una orden recibida en parte SOLO con `recepcion.iniciar` capturado después del cierre de la anterior. La app v0.5.2 guarda en memoria las órdenes ya iniciadas (`iniciadasEstaSesion` en `Recepcion.tsx`) y no vuelve a mandar "iniciar" para la misma orden hasta que se cierra la app: al finalizar una entrega (`recepcion.cerrar` aplicado) hay que sacar la orden de ese conjunto. Mientras tanto, si pasa, el conteo se rechaza con `recepcion_finalizada` y el mensaje le dice al operario que cierre y abra la app. Además: el rechazo `recepcion_finalizada` ahora deja un aviso que la oficina ve en la verificación de la orden.

Cambio solo de servidor (rama `entrada-t1b-diferencias`), compatible con la v0.5.2 instalada:

- Finalizar una recepción con faltantes ya NO cierra la orden: queda "recibida en parte" y **vuelve a aparecer en la lista de órdenes a recibir** como una orden sin empezar, con solo lo que falta (`ordenes_compra_detalle.cantidad_pedida` = lo pendiente, en la unidad de la línea; `recepcion: null`; `entrega_numero` = 2, 3…). Al entrar, el servidor abre la entrega siguiente.
- Sale de la lista cuando llegó todo, o cuando la oficina la cierra sin el resto.
- La lista también trae órdenes en estado `enviada`, `confirmada` y `en_camino`.
- `recepcion.cerrar` puede devolver `falta_recibir: N` (cantidad de artículos con pendiente).

Para la próxima APK (T1-C): mostrar "2ª entrega" en la tarjeta (`entrega_numero`), avisar al finalizar que la orden queda abierta con N artículos pendientes, y E-93 (confirmación con resumen al finalizar; cargar cantidad tocando el renglón).

## App Depósito → rechazos nuevos en la recepción (19/11/2026, rama `salida-compras`) — sin cambios en la app

Cambio solo de servidor, compatible con la APK instalada (los rechazos de negocio ya se le muestran al operario y no se reintentan):

- `recepcion.iniciar` / `recepcion.documento` sobre una orden **cancelada o finalizada** que todavía no tenía entrega: rechazo `orden_cerrada` ("La orden OC-… fue cancelada por la oficina: ya no se puede recibir mercadería…"). Antes se creaba la entrega y la orden cancelada volvía a "recibida en parte".
- `recepcion.item`, `recepcion.conformidad` y `recepcion.cerrar` sobre una entrega cuya orden la oficina ya cerró o canceló: rechazo `orden_cerrada`. Sobre una entrega cancelada: `recepcion_cancelada`.
- El primer conteo sobre una entrega "borrador" (la crea la oficina al subir la factura antes de que llegue la mercadería) la pasa a "en proceso" y la orden a "recibida en parte": desde ahí la oficina ya no puede cancelar ni editar la orden.
- La oficina ya no puede finalizar la orden mientras una entrega con conteos sigue abierta (409 "el depósito todavía está contando la entrega N").
- Para una próxima APK (opcional): al recibir `orden_cerrada`, sacar la orden de la lista local sin esperar la próxima sincronización.

## App Vendedor → Rendición única (27/11/2026, rama `vendedor-rendicion-unica`)

Origen: Freije rindió y le salieron DOS rendiciones (una por código de vendedor) y el retiro de $1.114.893 quedó en una sola; la billetera siguió mostrando el total; la sync de la billetera cortaba con 57014.

- **Servidor:** `/api/viajante/rendir` hace UNA llamada a `rendicion_crear` con todos los pagos del usuario, `p_cobrador_id` = código principal (`lib/vendedor/codigo-principal.ts`, el menor id) y `p_retiros_de` = todos sus códigos. Si la función v6 no está aplicada, cae al armado viejo por código (no rompe). El retiro se registra siempre en el código principal (`lib/cuenta-corriente/retiro.ts`).
- **SQL sin aplicar:** `20261127f_rendicion_unica_vendedor.sql` (rendicion_crear v6 con `p_retiros_de`, el resto igual a v5) y `20261127g_kardex_comision_vendedor_idx.sql` (índice parcial del kardex para la sync de la billetera: CONCURRENTLY, correrlo solo, fuera de transacción).
- **`/api/vendedor/pagos-pendientes`:** trae por pago y en el total `cheques_fisicos {cantidad, monto}`, `echeqs {cantidad, monto}` y `transferencias` (cheques contados una vez por cheque_id).
- **Outbox `cobro.registrar`:** cheque repetido en el mismo cobro o ya cargado para el cliente (mismo número, banco normalizado: "Patagonia" = "BANCO PATAGONIA") → RechazoNegocio `CHEQUE_REPETIDO`. Bancos distintos se aceptan. `lib/cheques/duplicados.ts` (también en `@gm/cheques`).
- **App (v0.4.19):** "Enviar rendición" sin elegir clientes; "Llevás a la oficina: Efectivo $X · N cheques $Y" y lo virtual aparte; el retiro se descuenta al instante en la billetera; rechazo del retiro en Retiro/Billetera (no en Inicio); en Cobrar "Falta monto del cheque N" con el campo en rojo, igual transferencias, y cheque/transferencia repetidos en el mismo cobro. La réplica del vendedor no trae cheques: el control contra cheques ya cargados del cliente lo hace solo el servidor.

## Condiciones de pago, fase 4 — lo que deja listo el servidor (fase 3, 19/11/2026, rama `cc-condiciones`)

Lo hizo cuentas corrientes (servidor y ERP). La parte visual de las apps es la **fase 4**. Migración `supabase/migrations/20261119q_deuda_vencida.sql` (**sin aplicar**; sin ella las respuestas traen `null` en los campos nuevos y nada se rompe).

### App Vendedor — fase 4 HECHA (19/11/2026, rama `vendedor-condiciones-pago`, APK v0.4.15 compilada sin instalar ni publicar)
- **Mis clientes → Con deuda → Toda / Deuda vencida / Deuda a vencer.** En cada fila: "Vencida $X" (rojo) o "A vencer $X · vence dd/mm". El dato viene en la réplica `vendedor_clientes` (`deuda_vencida`, `deuda_a_vencer`, `proximo_vencimiento`, una consulta por lote a `v_deuda_vencimiento`). Sin el dato el cliente no entra en "vencida" ni en "a vencer".
- **Ficha y alta:** condición (Contado / Cuenta corriente + días / Anticipado), forma (Efectivo / Transferencia / Cheque de N a M días), "Así queda: …" y código postal (se precarga con el de la localidad). Viajan los campos nuevos y además el texto viejo equivalente (`textoViejo`). Nada es obligatorio: el alta ya no exige condición de pago.
- **Pedido:** "Confirmar pedido" muestra la condición y deja cambiarla **solo para este pedido** (`cond.condPago` → `condicion_pago_pedido` en el payload → el outbox actualiza las columnas `*_pedido` con `columnasPedido`; si falla, el pedido igual queda con la de la ficha). El detalle del pedido la muestra.
- Código: `datos/condicion-pago.ts`, `pantallas/clientes/EditorCondicionPago.tsx`, `pantallas/pedido-nuevo/CondicionPagoPedido.tsx`; alias `@gm/condicion-pago` = `lib/clientes/condicion-pago.ts`.

### Deuda vencida / a vencer (App Vendedor: filtro "Deuda vencida / Deuda a vencer" en Mis clientes)
- **Fuente única en la base:** `v_deuda_vencimiento` (todos) y `cc_deuda_vencimiento(p_cliente_id)` (uno) → `cliente_id, saldo, vencida, a_vencer, vencimiento_mas_viejo, proximo_vencimiento`. Desde TS: `deudaVencidaClientes(supabase, ids)` / `deudaVencidaCliente(supabase, id)` en `lib/cuenta-corriente/deuda-vencida.ts`.
- **Regla:** cada débito vence en su `fecha_vencimiento` (o su fecha si no tiene); los créditos y pagos a cuenta sin imputar se aplican a lo más viejo; la deuda sin comprobante (ajustes de la apertura) cuenta como vencida. **Vencida** = vencimiento anterior a hoy; **a vencer** = el resto; `vencida + a_vencer = saldo`. Saldo ≤ 0: 0 y 0.
- **Sin señal:** la misma regla en `repartirVencimientos(saldo, debitos, hoy)` (`lib/cuenta-corriente/vencimientos.ts`, puro). Usar la del servidor cuando haya.
- **Para la réplica del vendedor:** agregar `v_deuda_vencimiento` al dataset de clientes (`lib/mobile/sync/vendedor.ts`) — el servidor de la sync es de la fase 4.
- `/api/clientes/saldos` y `/api/clientes` ya devuelven `deuda_vencida`, `deuda_a_vencer` y `proximo_vencimiento` junto al saldo.

### Freno de entrega para ANTICIPADO (App Chofer)
- **Regla de Juan:** la condición es la del pedido (`condicion_pago_tipo_pedido`) o la de la ficha. Si es **anticipado**, el pedido se toma, prepara y factura, pero **no se entrega sin un cobro registrado** para él. Alcanza con el cobro cargado en la app (pendiente de rendir); no hace falta que el ERP lo confirme. Nada frena la toma de pedidos.
- **Servidor:** `PATCH /api/chofer/viaje/[id]/parada` (y el outbox `viaje.parada`, que usa la misma ruta) responde **409** `{ codigo: "ANTICIPADO_SIN_COBRO", error, mensaje: "Este cliente paga por ANTICIPADO: registrá el cobro antes de entregar.", pedidos: [números] }` a "entregado" / "entregado parcial". Por la cola llega como rechazo definitivo con ese texto: **mostrarlo tal cual**.
- **Cuenta como cobro registrado:** un anticipo del pedido, un cobro (no rechazado ni anulado) imputado a sus comprobantes, comprobantes ya en $0, o **un cobro del cliente registrado en ese mismo viaje**.
- **La hoja del viaje** (`paradas[]`) trae `anticipado_sin_cobro: string[]` (números de pedido). Qué tiene que hacer la app:
  - con algo ahí, "Confirmar parada" (entregado / parcial) deshabilitado con el texto `TEXTO_ANTICIPADO_SIN_COBRO` y el botón de cobrar a mano;
  - sin señal: si se registró un cobro local para ese cliente en el viaje, ya se puede confirmar (es lo mismo que acepta el servidor).
  - Texto, código y regla en `@gm/cobro`: `TEXTO_ANTICIPADO_SIN_COBRO`, `CODIGO_ANTICIPADO_SIN_COBRO`, `anticipadoSinCobro`, `condicionPagoEfectiva`.
- **App Chofer: HECHO (19/11/2026, rama `chofer-condiciones`, v0.3.12)** — cartel + botón a Cobrar, cierre solo como "no entregado", habilita con un cobro local; condición y vencimientos en el cobro.
- **Mostrador** (`/api/mostrador/entregar`, web): anticipado sin cobro → 409 `ANTICIPADO_SIN_COBRO`; con el cobro registrado se entrega aunque quede pendiente de confirmar en /caja.

## Pedido en vivo (App Vendedor 0.4.23) — 15/12/2026

**Juan:** "a medida que vayan levantando el pedido me aparezca; si no hay señal que quede en la cola hasta que reciba señal el celular".

- **App Vendedor: HECHO** (rama `vendedor-pedido-en-vivo`, v0.4.23). Desde el primer artículo el pedido está en el ERP como "en_venta"; sin señal queda en la cola y sube solo, aunque no se haya confirmado y aunque la app se haya cerrado.
- **Orden de publicación:** primero el servidor (main), después la APK. La 0.4.22 sigue andando igual contra el servidor nuevo; la 0.4.23 contra el servidor viejo rechazaría `pedido.en_vivo`. Sin SQL.
- **ERP:** /clientes-pedidos muestra "en_venta" por defecto. Imprimir un "en_venta" ya no lo pasa a "impreso".
- **v0.4.24 (misma rama, reemplaza a la 0.4.23, que no se publica):** manda la app sobre la oficina; ningún pedido se pierde (segunda copia, Descartados, rechazos con Reintentar/Editar); un día sin señal sale por carriles; notificación "Volvió internet". Ver MOBILE.md §4.2.
- **Depósito: SÍ prepara un "en_venta"** (sin APK nueva): se ve con "(EL VENDEDOR SIGUE CARGANDO)" en el nombre, sigue "en_venta" mientras se prepara y pasa a "en_preparacion" al confirmar. No se puede cerrar ni facturar antes. Renglón cambiado o sacado después de separarlo: vuelve a pendiente con "AHORA SON…" / "DEVOLVER… AL ESTANTE (poné 0)". Pedido descartado con mercadería separada: queda a la vista hasta que la devuelven. Reglas en `lib/deposito/en-venta.ts`.
- **Chofer:** nada que hacer; un "en_venta" no se asigna al viaje hasta confirmar.
- **A futuro (sin OK de Juan todavía):** dos vendedores en el mismo pedido. Los guardados ya viajan por renglón.
