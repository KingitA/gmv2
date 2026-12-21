# MOBILE.md — Apps Android de GMV2 (vendedor · chofer · depósito)

> **Fuente de verdad** para las sesiones que portan cada módulo a su APK. Leé esto
> entero antes de tocar `mobile/`. La fundación (Sesión 0) está en `main` y validada
> en producción (§15). Cada sesión trabaja en su propia rama desde `main` y **nunca
> hace push a `main` sin confirmación explícita del dueño**: producción se despliega
> desde `main`.

---

## 0. TL;DR para la próxima sesión

> **Qué falta hacer en cada app (19/10/2026): `docs/PENDIENTES-APPS.md`.** Estado general del sistema: `docs/ESTADO-CONSOLIDADO.md`.

1. `cd mobile && npm install` (una vez). Tests del motor: `npm test` (128 tests).
2. Tu app vive en `mobile/apps/<app>/src`. Todo lo compartido está en
   `mobile/packages/core` (`@gm/core`, `@gm/core/ui`). **No dupliques** lógica: si dos
   apps la necesitan, va al core.
3. **Lecturas** ⇒ dataset replicado (`lib/mobile/sync/datasets.ts` en el servidor +
   `DATASETS` en tu app) y `useDataset`/`useFila` en la UI. Nunca `fetch` directo en
   una pantalla para mostrar datos.
4. **Escrituras** ⇒ `runtime.outbox.encolar({ tipo, payload, etiqueta })` y un handler
   en `lib/mobile/outbox/handlers.ts`. Nunca `fetch` POST directo desde una pantalla.
5. **Pantallas** ⇒ una ruta por pantalla; sheets/modales/pasos con `useOverlay` /
   `usePaso`; tabs/filtros con `useParamEstado`. Nunca `useState` para algo que el
   usuario percibe como pantalla (§8).
6. **Precios** ⇒ `@gm/pricing` (`prepararMotorCliente`) sobre la réplica. Jamás un
   precio "estimado" (§5).
7. Build: `npm run build:apks -- --apps <app> --notas "qué cambió"` ⇒
   `dist-apks/<app>-v<versión>.apk` (§13).
8. **OBLIGATORIO antes de cada commit/merge: `npm run typecheck:movil` en verde**
   (raíz del repo). Si tocás un archivo del ERP, agregalo primero a
   `scripts/typecheck-movil.alcance.json` (§14). `next build` NO detecta errores de
   tipo: así llegó a producción el `ReferenceError` del 18/09.
9. **Formatos, CUIT y códigos (LEER §20 antes de tocar cualquier pantalla)** ⇒ fecha
   `dd/mm/aaaa` en hora argentina, moneda `$1.000,32`, CUIT `xx-xxxxxxxx-x`, solo con
   `@gm/formato` y los inputs `MontoInput` / `FechaInput` / `CuitInput` de `ui.tsx`.
   Nunca `<input type="number|date">`, `parseFloat`, `toFixed`/`toLocaleString` en
   pantalla. Sin CUIT y CUIT repetido son VÁLIDOS (con reglas); el código de cliente lo
   asigna el servidor. `npm run typecheck:movil` falla si aparece un patrón prohibido.

---

## 1. Arquitectura y por qué

```
┌─────────────── APK (com.gm.<app>) ───────────────┐        ┌──────── ERP (Next 16 / Vercel) ────────┐
│ WebView (Capacitor 8) sirviendo dist/ LOCAL        │        │ /api/mobile/auth/*   login/refresh      │
│  React 19 + react-router 8 (rutas del módulo)      │ HTTPS  │ /api/mobile/sync/*   réplica            │
│  @gm/core: Replica · Outbox · Auth · Sincronizador ├───────►│ /api/mobile/outbox   mutaciones         │
│  IndexedDB (réplica, outbox, meta)                 │ Bearer │ /api/vendedor|chofer|deposito/* (igual) │
│  Android Keystore (refresh token)                  │        │ lib/pricing (motor isomórfico)          │
│  Plugins: app, network, secure-storage, GmLector   │        │ Supabase (service role solo servidor)   │
└────────────────────────────────────────────────────┘        └─────────────────────────────────────────┘
```

| Decisión | Elegido | Por qué (y descartado) |
|---|---|---|
| Contenedor | **Capacitor 8** con bundle local (`webDir: dist`, sin `server.url`) | Reusa React/TS y el código del ERP (motor de precios). Abre en ~0,45 s en el NuStar. *Descartado:* WebView remota (prohibido: requiere red para abrir); React Native / Kotlin nativo (reescritura total, no comparte el motor de precios). |
| UI | Vite + React 19 + Tailwind 4, SPA por app | Next no aporta nada dentro de un APK (no hay SSR) y sus server actions no existen offline. |
| Router | **react-router 8** `createBrowserRouter` | Historial real del WebView; `window.history.state.idx` permite decidir el botón atrás (§8). |
| Base local | **IndexedDB** (`idb`) | Sin plugin nativo: mismo código en WebView, navegador (dev) y tests (fake-indexeddb). Volumen chico (miles de filas). Transacciones atómicas. *Descartado:* SQLite (`@capacitor-community/sqlite`): plugin nativo extra y sin beneficio a este volumen. Revisar si un dataset supera ~50 MB. |
| Acceso a datos | **Todo por API routes con Bearer** | Según las migraciones del repo, las tablas centrales **no tienen RLS**: supabase-js directo desde el APK con la anon key expondría todo. Las API routes ya encapsulan permisos y lógica. El APK **no contiene ninguna key de Supabase**. |
| Invalidación de precios | **Sondeo corto** `GET /api/mobile/sync/estado` cada 15 s con la app en primer plano | Realtime de Supabase exigiría la anon key en el APK + publicar tablas sin RLS. El sondeo es 1 fila, barato, y dispara el delta en segundos. Background: al volver a primer plano + periódico. |
| Sync de lecturas | **Snapshot** (hash) para datasets chicos, **delta** por log de cambios para grandes | El log (`mobile_cambios`, alimentado por triggers) no depende de columnas `updated_at` que no se pudieron verificar en producción, y captura borrados. |
| Escrituras | **Outbox** FIFO con clave de idempotencia UUID del dispositivo | Operación offline real; reintentos seguros (§4). |

---

## 2. Estructura

```
MOBILE.md                         ← este archivo
lib/pricing/                      ← motor de precios (ERP + apps)
  isomorfico.ts                     frontera del paquete @gm/pricing (solo módulos puros)
  calculator.ts formula-evaluator.ts segmento.ts calcular-precio-pedido.ts  (ya existían)
  resolver.ts                       lista/método/bonif por ítem (extraído de lib/actions/pedidos.ts)
  motor.ts                          precioArticuloParaCliente / prepararMotorCliente
  vigencia.ts                       programados + reconstrucción "a fecha X"
  cargar-insumos.ts                 (NO isomórfico) carga insumos desde Supabase en el servidor
lib/mobile/
  contrato.ts                       tipos del protocolo HTTP (compartidos con las apps: @gm/contrato)
  sesion.ts auth-server.ts          sesión bearer, login/refresh, registro de dispositivos
  sync/motor.ts sync/datasets.ts    motor snapshot/delta + registro de datasets
  outbox/idempotencia.ts outbox/handlers.ts   idempotencia + registro de mutaciones
  precios-integridad.ts             re-verificación de precios de pedidos offline
app/api/mobile/{auth/login,auth/refresh,auth/logout,sync/[dataset],sync/estado,outbox}
app/api/precios-programados + app/tablas/precios-programados   (ERP: vigencia programada)
supabase/migrations/20260918_mobile_fundacion.sql              (aditiva; ver §10)
mobile/
  package.json                      workspaces: packages/*, apps/*
  vite.app.ts tsconfig.base.json    config compartida (alias @gm/pricing, @gm/contrato)
  packages/core/                    @gm/core
    src/db/idb.ts                     esquema IndexedDB (meta, rows, outbox, kv)
    src/sync/replica.ts outbox.ts sincronizador.ts reloj.ts
    src/auth/auth.ts net/api.ts net/errores.ts
    src/nav/atras.ts nav/hooks.ts     navegación (§8)
    src/scanner/detector.ts lector.ts lector de códigos (§11)
    src/platform/*                    Capacitor: red, almacén seguro, ciclo de vida
    src/react/*                       GmProvider, hooks, montarApp()
    src/ui/*                          Encabezado, Frescura, ListaVirtual, Hoja, Login, Pendientes
    test/*.test.ts                    invariantes (vitest)
  packages/capacitor-lector/        plugin nativo GmLector (broadcast intent)
  apps/{vendedor,chofer,deposito}/  src/ + android/ + capacitor.config.ts + version.json + CHANGELOG.md
  scripts/build-apks.mjs crear-keystores.mjs entorno.mjs
dist-apks/                          salida de APKs (gitignored)
```

Imports en las apps: `@gm/core`, `@gm/core/ui`, `@gm/core/styles.css`, `@gm/pricing`,
`@gm/contrato`. El ERP web no importa nada de `mobile/`.

---

## 3. Arranque (requisito "abre sin red")

`montarApp()` → `crearRuntime()` abre IndexedDB, lee la sesión del Keystore, carga
metas y outbox **sin ningún request**, y pinta. La red se usa después
(`Sincronizador.iniciar()`). Medido en el NuStar 65-sp: **TotalTime 440 ms** en frío
(presupuesto: < 3 s). Bundle chofer: 384 KB JS (121 KB gzip), APK 3,3 MB.

---

## 4. Contratos del motor de sync

### 4.1 Réplica (lecturas)

`GET /api/mobile/sync/<dataset>?cursor=<opaco>` → `RespuestaSync`
(`lib/mobile/contrato.ts`):

```ts
{ dataset, modo: "snapshot"|"delta", cursor, generado_at /* hora servidor */,
  sin_cambios, upserts: FilaReplica[] /* {id, ...} */, deletes: string[] }
```

- **snapshot**: el cliente reemplaza el dataset entero. Cursor `s:<hash>`; si el
  cliente ya tiene ese hash, `sin_cambios: true` y no viaja nada.
- **delta**: cursor `d:<seq>:`. El servidor lee `mobile_cambios` (seq > cursor, más
  una re-lectura de 3 min por commits fuera de orden), recarga SOLO las filas
  afectadas y devuelve como `deletes` las que ya no existen o salieron del alcance
  del usuario. Cae a snapshot si: el log no existe (migración sin aplicar), el cursor
  quedó antes del log retenido (30 días) o hay > 4000 cambios.
- Alcance = el del usuario (cargas con el cliente Supabase del bearer). El log se lee
  con service role (solo metadatos).

Invariantes del cliente (`packages/core/src/sync/replica.ts`, tests en `test/replica.test.ts`):

| | |
|---|---|
| R1 | Un sync se aplica atómico (filas + cursor en una transacción) o no se aplica. |
| R2 | snapshot reemplaza; delta solo toca upserts/deletes. |
| R3 | El cursor solo avanza con datos aplicados. |
| R4 | Un error de sync no borra datos: queda en `meta.error` y la UI sigue mostrando la réplica. |
| R5 | Un solo sync en vuelo por dataset. |
| R6 | La frescura es la hora del **servidor** (`generado_at`), no la del reloj del equipo. |

**Frescura visible**: todo dato leído de la réplica se muestra con `<Frescura dataset="…" />`
("Datos al 18/09 14:30 (hace 3 min)" + botón Actualizar; ámbar si está viejo).

**Cuándo sincroniza** (`Sincronizador`): al abrir, al volver a primer plano, al
recuperar red, sondeo de `/sync/estado` cada 15 s en primer plano (si cambió
`cambios_seq` ⇒ re-sync de datasets `invalidable`), periódico por dataset (`cadaMs`).
Orden: **primero se envía el outbox, después se lee.**

**Refresco parcial** (desde la sesión Vendedor, aditivo): `GET /api/mobile/sync/<ds>?ids=a,b`
→ `RespuestaParcial { dataset, generado_at, upserts, deletes }` para los datasets que declaran
`porIds` (caros por fila: cuenta corriente de un cliente, detalle de un viaje). El cliente lo
aplica como parche (`replica.refrescarIds`): no mueve cursor ni frescura. Máx. 25 ids.

**Agregar un dataset** (sesión de cada app):
1. Servidor: `DatasetDef` en `lib/mobile/sync/datasets.ts` (`nombre`, `roles`,
   `tablas` si es delta, `cargar(ctx, ids?)`). Si ya existe un GET del módulo con la
   forma correcta, envolvelo con `llamarGET` (ej. `chofer_viajes`): cero duplicación.
2. Delta: la tabla debe tener el trigger `trg_mobile_cambios` con el `ref` correcto
   (id de la fila del dataset). Agregalo en una migración nueva con el mismo patrón.
3. App: `{ nombre, prioridad, invalidable?, cadaMs? }` en `DATASETS`.

**Agregar una COLUMNA a un dataset delta ⇒ subir `version`** (trampa encontrada el
22/09/2026 con `imagen_url` en `deposito_articulos`). Un dataset delta solo reenvía las
filas que **cambiaron**: los equipos que ya tienen cursor nunca reciben la columna nueva
—sus filas no cambiaron— y la pantalla muestra el campo vacío para siempre, mientras en
la base el dato está. `DatasetDef.version` (número opcional) viaja dentro del cursor: si
el cursor del equipo es de otra versión, el próximo sync es un **snapshot completo**, que
reemplaza el dataset entero (R2). Un dataset sin `version` se comporta igual que antes.
Verificado en el NuStar: cursor `d:2048:v2-…`, 2015 artículos rebajados, foto visible.

### 4.2 Outbox (escrituras)

`POST /api/mobile/outbox` con `MutacionOutbox`:
`{ idempotency_key /*UUID v4 del equipo*/, tipo, payload, capturado_at, device_id, app, app_version }`

| Respuesta | Significado | Cliente |
|---|---|---|
| 200 `aplicado` | aplicada ahora | marca **enviado** |
| 200 `duplicado` | la clave ya se había aplicado; devuelve el resultado original | marca **enviado** |
| 422 `rechazado` | regla de negocio; nunca se aplicará | marca **rechazado**, lo muestra; el usuario lo descarta |
| 409 `reintentable:false` | misma clave con otro payload (bug) | **rechazado** |
| 409 `reintentable:true`, 5xx, red, timeout | transitorio | **pendiente**, backoff 2 s → 5 min |
| 401 | sesión inválida | pendiente; se reenvía tras volver a ingresar |

Invariantes (`packages/core/src/sync/outbox.ts`, tests en `test/outbox.test.ts`):
O1 persiste antes de devolver · O2 la clave nunca cambia · O3 FIFO estricto (un
transitorio frena a los siguientes) · O4 rechazo no bloquea · O5 single-flight ·
O6 crash en "enviando" ⇒ pendiente (reenvío resuelto como duplicado) · O7 sin sesión
no envía · O8 cada item solo se envía con la sesión del usuario que lo capturó
(la activa, o la suya **aparcada** tras un cambio de turno: §7) · O9 el parche de
réplica (`resultado.replica`) se aplica ANTES de marcar el item enviado · **O10 tope de
reintentos** (20/10/2026): con 30 fallos en que el servidor CONTESTÓ con 5xx **y** más de
24 h desde el primero, el item pasa a "rechazado" (deja de frenar la fila; el usuario lo ve
y lo descarta). Los cortes de red no cuentan, así que el trabajo hecho sin señal nunca se
rechaza, y una caída de producción de horas tampoco. El FIFO es
**por usuario**. `enviar({forzar:true})` ignora el backoff: lo usa el sincronizador
cuando sabe que el servidor responde (volvió la red / primer plano / el sondeo
contestó), así lo acumulado sin señal sale en segundos y no en "hasta 5 min". Un item que
ya llegó a 30 fallos de servidor respeta el backoff aunque se fuerce (O10). **O11**
(15/12/2026): `reemplazar()` / `retirarSinSalir()` cambian o sacan una operación SOLO si nunca
se intentó enviar (`salio`); conserva el lugar en la fila y toma clave nueva. Es lo que agrupa
los guardados del pedido en vivo. **O12** carriles (`ctx.grupoDe`, solo vendedor: cliente): el
FIFO vale dentro del carril; uno trabado no frena a los demás. Siempre de a uno. Dos cortes de
red seguidos cortan la pasada; apenas una entra, las cortadas por red salen sin esperar su
backoff. **O13** un 200 que no dice "aplicado"/"duplicado" (portal de WiFi) es transitorio.
**O14** lo aplicado se compara con lo mandado (`ctx.verificar`) antes de darla por enviada; si
falta algo se reenvía con clave nueva (2 veces) y después queda "rechazada" (`INCOMPLETO`).
Chofer y depósito no pasan `cola`: siguen con una sola fila.

> **Pedido en vivo (vendedor 0.4.23, 15/12/2026).** Al primer artículo la app encola
> `pedido.en_vivo` y el pedido nace "en_venta" en el ERP; cada cambio viaja por renglón (cantidad
> absoluta) y a lo sumo hay un guardado que ya salió y uno sin salir. Confirmar es el
> `pedido.crear` de siempre, con `en_vivo: true` + `quitados`/`sin_cambios`. **Manda la app**
> (desde 0.4.24): el pedido queda igual al carrito; lo que agregó la oficina baja al carrito con
> aviso, y si se confirmó sin verlo se saca y se le cuenta al vendedor (`sacados`). Solo
> `pedido.descartar_vivo` con `explicito: true` borra (solo "en_venta"); un carrito vacío no se
> manda y el servidor rechaza un guardado que vacíe el pedido (`CARRITO_VACIO`). Reglas en `apps/vendedor/src/datos/en-vivo.ts` y `lib/pedidos/carrito-vivo.ts`;
> pruebas de punta a punta en `packages/core/test/pedido-en-vivo.test.ts`.

#### Un pedido nunca se pierde (vendedor 0.4.24, 15/12/2026) — requisito n.º 1 de Juan

Invariante: el pedido está **entero y confirmado en el servidor, o entero en el equipo**. Nunca
ninguno, nunca a medias sin avisar. No relajar ninguna de estas reglas:

- **Se suelta recién con la prueba**: `verificar` (`apps/vendedor/src/datos/cola.ts`) compara
  artículos, cantidades y `confirmado` contra lo que el servidor dice tener (O14). El servidor
  cambia el estado a lo ÚLTIMO (`confirmarPedidoVendedor`): cortado a la mitad sigue "en_venta".
- **Un rechazo no borra**: queda en Mis pedidos con motivo, Reintentar y Editar. Es `protegida`:
  ningún botón genérico ni el tiempo la descartan. Un artículo que no entra no frena a los demás
  (`acepta_parcial` → `afuera`): queda como pedido aparte con el motivo.
- **Segunda copia** (`datos/respaldo.ts`): carritos, pedidos confirmados, altas de cliente,
  descartes y Descartados, un archivo cada uno en `files/respaldo` (plugin GmArchivos: temporal +
  fsync + rename). `datos/recuperacion.ts` repone lo que falte ANTES de la primera pantalla y del
  primer envío, con la misma clave (no duplica). Los cobros NO tienen segunda copia.
- **Base que no abre**: 3 intentos y después una base nueva (`abrirBaseDeLaApp`), recordada.
- **No se pudo guardar**: `datos/escritor.ts` reintenta y tapa la pantalla con el aviso.
- **ERP sin actualizar** ("Operación desconocida"): el carrito sigue como pendiente y se reintenta
  cada 10 min; confirmar anda igual (va entero).
- **Descartar** pide confirmación y queda 15 días en Descartados (`datos/guardados.ts`).

#### Aviso de que volvió internet (vendedor 0.4.24)

Plugin `packages/capacitor-avisos` (WorkManager, sin Firebase). Con algo en la cola hay UN trabajo
con condición "hay conexión"; con la cola vacía se cancela. Espera 60 s (y 45 s más si el proceso
vive, porque puede estar enviando sola) y avisa una vez; vuelve a avisar recién después de abrir
la app. Sobrevive a sacarla de recientes y a reiniciar. No sobrevive a "Forzar detención" ni,
en algunas marcas, al ahorro de batería agresivo: el aviso llega tarde o no llega, el pedido sigue.

> **Por qué existe O10.** Del 18/09 al 20/10/2026 una recepción "faltante" del NuStar falló
> 1.156 veces (la base rechazaba el valor, ver §17 "v0.3.0") y se reenviaba **cada 15 s**
> por el `forzar` del sondeo. Como era "transitorio", no se podía descartar y trabó la fila
> un mes entero, incluido un "Abrir pedido" urgente. Afecta a las TRES apps (está en
> `@gm/core`): vendedor y chofer lo reciben en su próxima APK.

Servidor (`app/api/mobile/outbox/route.ts`): reserva la clave en `mobile_idempotencia`
(`procesando`) → handler → `aplicado|rechazado` guardando el resultado; error
transitorio ⇒ libera la reserva. Reserva huérfana (> 2 min) se re-toma con CAS.

**Contrato de un handler** (`lib/mobile/outbox/handlers.ts`):
- `validar(payload)` → string = rechazo definitivo.
- `aplicar(ctx, m)` → resultado; `throw new RechazoNegocio(msg)` para rechazo definitivo;
  cualquier otra excepción = transitoria.
- **Debe ser idempotente por sí mismo** (segunda defensa): guardar `idempotency_key`
  en la fila de negocio con índice UNIQUE y, ante `23505`, devolver la existente; o
  hacer todo en una RPC transaccional. Así un crash entre "aplicar" y "completar la
  reserva" nunca duplica.
- Reusar la lógica existente: el handler llama a la misma función que la API route
  web (extraerla a `lib/` si hoy vive dentro del route handler o de una server action).
- `m.capturado_at` es la hora (corregida contra el servidor, ver `Reloj`) en que el
  operario hizo la operación: usala para todo lo que dependa del momento (precios).

**Parche de réplica** (desde la sesión Depósito, genérico): si el handler devuelve
`{ ..., replica: [{ dataset, upserts, deletes }] }`, el dispositivo vuelca esas filas
a su réplica (`Replica.parchear`, sin mover cursor ni frescura) antes de dar la
operación por enviada. Con eso la pantalla nunca "vuelve atrás" entre el envío y el
próximo sync. **Overlay optimista**: `useNoEnviados()` (lectura sincrónica, por
índice) da las operaciones pendientes/rechazadas; cada app superpone las suyas sobre
la réplica con funciones puras (ver `apps/deposito/src/datos/overlay.ts`). Un
rechazo dispara un re-sync inmediato.

**Retirar** (desde la sesión Vendedor): `outbox.retirar(key)` saca del outbox una operación
que TODAVÍA NO SALIÓ (pendiente o rechazada; una que está viajando no se toca) para que el
usuario la corrija. La corrección es una operación NUEVA (O2 intacto). Si un envío anterior
llegó y se perdió la respuesta, el duplicado lo evita el id LÓGICO del payload
(`pedido.local_id` ⇒ `pedidos.movil_local_id` UNIQUE), no la clave del outbox.

UI: contador de pendientes **siempre visible** en el `Encabezado` (ámbar = pendientes,
rojo = rechazadas); `/pendientes` lista cada operación con su estado.

### 4.3 Reloj

`Reloj` mide el desfasaje dispositivo↔servidor en cada `/sync/estado` y corrige
`capturado_at` y la aplicación de precios programados. Offline usa el último
desfasaje conocido.

---

## 5. Precios (requisito innegociable)

**El precio que muestra la app es siempre el de facturación.** No hay precios
"estimados": el dispositivo replica los **insumos** y calcula con el **mismo código**
que el servidor.

- **Motor isomórfico**: `lib/pricing/isomorfico.ts` (alias `@gm/pricing`).
  `prepararMotorCliente(insumos, overrides).precio(articulo)` devuelve
  `precio, precioNeto, contado, ivaIncluido, especial, bonif*, listaId, metodoRaw…`.
  `previewPrecioArticulo` y `previewPreciosArticulos` (ERP web) ya usan este motor;
  `createPedido`/`agregarItemPedido` usan el mismo `resolver.ts`. Un test verifica que
  el paquete no importa nada fuera de `lib/pricing`.
- **Insumos replicados** (vendedor): `precios_articulos` (columnas de precio +
  descuentos tipados), `precios_listas`, `precios_reglas`, `precios_programados`,
  `precios_clientes` (listas/métodos de la ficha + condiciones por proveedor/marca +
  bonificaciones activas). Todos `invalidable` (se refrescan en segundos).
- **Regla de facturación**: el pedido se factura a los precios que el vendedor TENÍA A
  LA VISTA al capturarlo: los vigentes a `min(capturado_at, precios_al)`, donde
  `precios_al` es la frescura más vieja de los datasets `precios_*` del equipo (viaja en
  el pedido). Es una precisión de la sesión Vendedor sobre la regla original ("vigentes en
  `capturado_at`"): con esa sola, un cambio hecho en el ERP mientras el equipo no tiene
  señal daba SIEMPRE diferencia (el equipo no puede conocer un cambio que no recibió) y
  el pedido se facturaba a un precio distinto del que vio el cliente, que es justo lo que
  el requisito prohíbe. Así el recálculo da idéntico por construcción y una diferencia
  vuelve a significar bug o dato corrupto (detalle en §18). **Tope (decisión del dueño,
  21/09/2026): si al capturar hacía MÁS DE 24 HS que el equipo no actualizaba precios, la
  garantía se pierde** — rige el precio del sistema cuando INGRESA el pedido, no hay alerta
  de integridad (la diferencia es esperable) y la app muestra un cartel fijo. Regla pura y
  compartida: `lib/vendedor/vigencia-precios.ts`. Al sincronizar,
  el handler `pedido.crear` llama `verificarPreciosCapturados()` (`lib/mobile/precios-integridad.ts`):
  reconstruye los insumos a esa hora (`precio_insumos_historial` + programados),
  recalcula y compara. **Diferencia ⇒ alerta en `mobile_alertas_integridad` para el
  admin** y se factura con el precio del servidor (el dispositivo nunca dicta
  precios). Al vendedor no se le muestra ninguna "corrección".
- **Vigencia programada**: `/tablas/precios-programados` (admin/administrativo) carga
  cambios con fecha/hora (artículo: precio base/compra/ganancia/bonif/especial; lista:
  recargos). Los flujos existentes siguen "rigiendo ya" (default intacto). Los
  dispositivos descargan los pendientes y los aplican solos
  (`aplicarProgramados(…, reloj.ahora())`; `proximaVigencia()` para re-renderizar a
  la hora exacta). La base los materializa con `aplicar_precios_programados()`
  (pg_cron cada minuto + oportunista en `/sync/estado`), registrando el historial con
  `vigente_desde = vigencia programada`.
- **Limitaciones conocidas**: los joins `rubros.slug` y `proveedores.tipo_descuento`
  no se versionan (se toma el valor actual); cambios programados solo sobre columnas
  (no alta/baja de descuentos tipados). Si el proyecto no tiene pg_cron, los pedidos
  web tomados después de una vigencia y antes de que algún equipo sondee
  `/sync/estado` usan el precio anterior ⇒ **habilitar pg_cron** (ver §10).

---

## 6. Políticas de conflicto por operación

Base común: clave de idempotencia por operación (dos envíos = una aplicación),
validación con las mismas reglas que la web, `capturado_at` como momento de negocio.

| Operación (tipo) | App | Política |
|---|---|---|
| `pedido.crear` | vendedor | Una clave por pedido. Precios a `capturado_at` con re-verificación (§5). Si el cliente fue desactivado/reasignado entre captura y sync ⇒ rechazado con motivo. Stock: misma regla que la web al crear. |
| `pedido.editar` (ítems/condiciones) | vendedor | Solo si `esPedidoEditable(estado)` al aplicar; si el pedido pasó a preparación/facturación ⇒ rechazado con `motivoBloqueo()`. Ítems se envían como **estado final de la línea** (cantidad absoluta), no como deltas ⇒ reenviar es inocuo. |
| `cliente.editar` | vendedor | **Compare-and-set por campo**: el payload lleva `{campo: {antes, despues}}`; se aplica cada campo cuyo valor actual == `antes`; los que otro usuario cambió mientras tanto ⇒ rechazo parcial listando esos campos. Dos vendedores sobre el mismo cliente solo chocan en el mismo campo. |
| `cliente.crear` | vendedor | Dedupe por CUIT/código: si ya existe ⇒ rechazado indicando el existente. |
| `cobro.registrar` | vendedor | Plata: nunca se fusiona ni se descarta. Se imputa a lo pendiente **al aplicar**; excedente queda a cuenta (igual que la web). |
| `cobro.anular` | vendedor | Solo si no está rendido/confirmado al aplicar; si no ⇒ rechazado. |
| `devolucion.registrar` | vendedor, depósito | Precio de la mercadería = último precio de venta al cliente a `capturado_at` (`precio-historico`). |
| `viaje.iniciar` | chofer | Abrir el viaje en el equipo = iniciarlo (despachado → en_curso). Idempotente. |
| `viaje.parada` | chofer | Resultado de la parada como valor ABSOLUTO (la última manda; reenviar es inocuo). Motivos obligatorios = los de la web; "cobrar sí o sí" se valida con lo cobrado que YA llegó (FIFO: los cobros van antes). |
| `viaje.cobrar` | chofer | Payload = body del cobro web. Plata: nunca se fusiona ni se descarta; `cobranza_crear` deduplica por la clave. Fotos sin señal viajan adentro (`fotos_pendientes`). Rechazo de negocio de la RPC ⇒ 422 (definitivo). |
| `viaje.cobro_anular` | chofer | Solo cobros que YA están en el servidor y siguen `pendiente_rendicion` sin rendición confirmada; ya anulado ⇒ éxito. Un cobro que todavía no salió del equipo se anula LOCALMENTE (`outbox.retirar`), sin viajar. |
| `viaje.devolucion` | chofer | `id` generado en el equipo ⇒ reenviar no duplica; el cobro que la descuenta va después en el FIFO y la referencia por ese id. |
| `viaje.gasto` | chofer | RPC `viaje_gasto_registrar` idempotente por clave. Sin viaje (billetera sola): segunda defensa por concepto+monto+10 min. |
| `viaje.finalizar` | chofer | Transición idempotente: si ya estaba en rendición/completado ⇒ éxito (duplicado). Requiere outbox del viaje vacío (FIFO lo garantiza). Paradas sin resolver ⇒ rechazado (y la app lo valida antes). |
| `picking.item` | depósito | **Valor absoluto** de cantidad preparada por línea; último escritor gana por línea; si el pedido ya se cerró ⇒ rechazado. |
| `recepcion.item` | depósito | Igual que picking (conteo absoluto por ítem). `unidad` opcional (`bulto`/`unidad`, 16/11): sin ella vale la unidad de la línea de la OC; el servidor convierte a **unidades** al finalizar (`lib/deposito/unidades.ts`, §17). |
| `stock.ajustar` | depósito | Se envía como **conteo** (cantidad observada + stock que veía el operario). El servidor aplica el conteo; si el stock cambió entre captura y sync, registra la diferencia como alerta (no se descarta el conteo). |
| rendiciones, OCR de comprobantes, BCRA, fotos | — | **Online-only** (§9): requieren al servidor en el momento. La UI lo indica y deshabilita sin red. |

---

## 7. Auth de dispositivo

- Login una vez: `POST /api/mobile/auth/login {email, password, app}` → `SesionMovil`
  (access + refresh token, roles). Valida que el usuario tenga el rol de la app.
- El refresh token se guarda en **Android Keystore** (`@aparajita/capacitor-secure-storage`).
  Al abrir, la sesión se restaura sin red.
- `Auth.accessToken()` renueva si faltan < 2 min (single-flight: con rotación de
  refresh tokens dos renovaciones paralelas se invalidan entre sí).
- **Solo se vuelve al login si el servidor responde 401** al refresh (revocada,
  usuario sin rol, dispositivo dado de baja en `mobile_dispositivos.revocado`). Un
  error de red nunca desloguea.
- Servidor: `lib/supabase/server.ts#createClient()` detecta `Authorization: Bearer`
  y crea un cliente sin cookies con ese JWT (RLS como el usuario; `getUser()` lo
  valida). Por eso **todos** los endpoints existentes (`requireAuth`,
  `requireVendedor`) funcionan con la app sin tocarlos. La web (cookies) no cambia.
- CORS solo para orígenes de las apps (`https://localhost`, `capacitor://localhost`,
  dev de Vite) en `lib/supabase/middleware.ts`; sin credenciales.
- El APK contiene **cero** secretos (ni siquiera la anon key): solo la URL del ERP.
- **Equipos compartidos entre turnos** (`runtime.cambiarUsuario()`): si el que se va
  tiene operaciones sin enviar, su sesión queda **aparcada** en el Keystore
  (`Auth.aparcar`); el outbox la usa SOLO para enviar lo que ese usuario capturó
  (`tokenAparcado`, con refresh propio) y se descarta y revoca sola cuando ya no le
  queda nada pendiente, o cuando el mismo usuario vuelve a ingresar. No se puede
  "retomar" sin contraseña. Sin pendientes es un logout normal. El login recuerda
  los emails usados en el equipo (chips). `SesionMovil.user.nombre` viene en el login.
  `ConfigApp.replicaPorUsuario: false` (depósito) evita re-descargar la réplica al
  cambiar de usuario cuando los datasets no dependen de quién mira.

**Matriz de autenticación**: todas las llamadas de las apps van a API routes con
Bearer. supabase-js directo: **ninguna** (sin RLS verificada no es seguro). Las 4
pantallas web que hoy usan supabase-js del navegador
(`app/vendedor/page.tsx`, `chofer/[viajeId]/cliente/[clienteId]`, `deposito/layout.tsx`,
`deposito/preparar-pedidos/page.tsx`) deben pasar a datasets/endpoints al portarse.

---

## 8. Navegación

Regla: **toda pantalla que el usuario percibe como pantalla es una entrada de historial.**

| Qué es | Cómo | ¿Historial? |
|---|---|---|
| Pantalla / detalle | ruta propia (`/viajes/:id/pedidos/:pid`) | sí |
| Paso de wizard | `usePaso(total)` → `?paso=N` | sí (atrás = paso anterior) |
| Sheet, modal, zoom de foto, confirmación | `useOverlay("nombre")` → `?ver=nombre` + `<Hoja>` | sí (atrás lo cierra) |
| Tabs | `useParamEstado("tab")` | no (replace): atrás sale de la pantalla |
| Filtros, búsqueda, orden | `useParamEstado(...)` | no (replace) |

**Botón atrás físico** (`nav/atras.ts`, instalado por `montarApp`): con historial ⇒
`back`; abierto directo en un detalle ⇒ padre lógico (`/a/b/c` → `/a/b`); en `/` ⇒
**minimiza** (el outbox sigue vivo). El bundle solo tiene rutas del módulo; cualquier
URL desconocida redirige a `/`: **no existe forma de llegar a una ruta del ERP**.
La flecha del `Encabezado` usa la misma decisión.

**Inventario a migrar** (hoy son `useState` + `useBackTrap`):

| Pantalla web | Estado actual | En la app |
|---|---|---|
| `vendedor/*` | ✅ migrado — ver "Vendedor → Navegación" (§18) | |
| `chofer/*` | ✅ migrado — ver "Chofer → Navegación" (§19) | |
| `deposito/*` | ✅ migrado — ver "Depósito → Navegación" (§17) | |

`lib/vendedor/use-back-trap.ts` queda para la web; **no se usa en las apps**.

---

## 9. Matriz endpoint → estrategia

R = réplica (dataset) · O = outbox (tipo) · L = online-only. Tablas según el código
de cada route (introspección de la base bloqueada en esta sesión; verificar).

### Vendedor ✅ (implementado — detalle en §18)
| Endpoint web | Estrategia en la app |
|---|---|
| GET `me` | R `vendedor_me` (envuelve el GET) |
| GET `clientes` | R `vendedor_clientes` (lista + campos de ficha + bonificaciones, por lote); búsqueda y filtros LOCALES |
| GET `cliente/[id]`, `cliente/[id]/bonificaciones`, `cliente/[id]/comprados`, `articulos?vista=habituales` | R `vendedor_cc` (una fila por cliente; refresco parcial `?ids=` al abrir la ficha con señal) |
| POST `clientes` | O `cliente.crear` (id generado en el equipo) |
| PATCH `cliente/[id]` | O `cliente.editar` (CAS por campo; también reasignar vendedor) |
| PUT `cliente/[id]/bonificaciones` | O `cliente.bonificaciones` |
| GET `articulos` (6 vistas), `catalogo`, `proveedores`, `articulos-ventas`, `precios-listas`, `catalogos-ficha`, `zonas`, `cuentas-bancarias` | R `vendedor_articulos` (delta) + R `vendedor_catalogos`; vistas y búsqueda LOCALES |
| POST `zonas`, `localidades` | **L** (dedupe contra toda la base; alta rara) — antes figuraban como O |
| GET `pedidos`, `pedidos/[id]` | R `vendedor_pedidos` (delta; 90 días + vivos, tope 250) |
| server actions `createPedido`, `agregarItemPedido`, `actualizarCantidadItem`, `eliminarItemPedido`, `aplicarCondicionesPedidoVendedor`, `confirmarPedidoVendedor` | borrador LOCAL durable + O `pedido.crear` / `pedido.editar` (una operación con el estado final) |
| server action `softDeletePedido` *(no estaba en la matriz)* | O `pedido.eliminar` (idempotente) |
| server actions `previewPrecioArticulo`, `previewPreciosArticulos`, `previewPreciosListas` *(la última no estaba)* | motor local (`@gm/pricing`) sobre `precios_*` |
| GET `billetera`, `comisiones`, `comisiones/detalle`, `pagos-pendientes`, `estadisticas`, `/api/viajante/rendiciones` | R `vendedor_billetera` (filas por id; detalle de comisión de los 150 pedidos más recientes; el resto **L** con estado vacío) |
| GET/POST `viajes`, GET/PATCH `viajes/[id]` *(el PATCH tiene dos acciones)* | R `vendedor_viajes` · O `viaje.crear`, `viaje.cliente_no_va` (absoluto), `viaje.estado` (idempotente) |
| `/api/viajante/cobro`, `cobro/[id]`, `devolucion` | O `cobro.registrar`, `cobro.anular`, `devolucion.registrar` (id generado en el equipo) |
| `/api/viajante/rendir` | **L** (RPC atómica de plata) |
| POST `buscar-foto` | código de barras: LOCAL (BarcodeDetector + catálogo) · identificar por foto: **L** (IA) |
| `/api/pagos-clientes/ocr` | **L** en segundo plano (la fila del cheque nace al instante; sin señal la foto viaja dentro del cobro como `fotos_pendientes`) — ver §18 "Cheques" |
| `/api/bcra/deudor/*` | O `bcra.consultar` (encolada después del cobro; nunca frena el FIFO: si el BCRA no responde, aplica con `sin_respuesta`) |
| PDF de comprobantes y remitos | **L** |

### Chofer ✅ (implementado — detalle en §19)
| Endpoint web | Estrategia en la app |
|---|---|
| GET `me` | R `chofer_me` (envuelve el GET) |
| GET `viaje/[id]` (hoja de ruta calculada; iniciaba el viaje al leerlo) | R `chofer_viajes` (leído con `x-gm-sin-iniciar`) · O `viaje.iniciar` al abrir el viaje en el equipo |
| GET `viaje/[id]/cliente/[clienteId]` + lo que `ComprobantesSelector` leía con supabase-js + `v_saldo_clientes` + `precio-historico` | R `chofer_viaje_clientes` (una fila por parada: ficha + comprobantes cobrables + pedidos + últimos precios facturados) |
| PATCH `viaje/[id]/parada` | O `viaje.parada` (absoluto) |
| POST `viaje/[id]/cobro` · DELETE `cobro/[pagoId]` | O `viaje.cobrar` / `viaje.cobro_anular` (el cobro todavía no enviado se anula en el equipo) |
| POST `viaje/[id]/devolucion` | O `viaje.devolucion` (id del equipo) |
| POST `viaje/[id]/finalizar` | O `viaje.finalizar` (idempotente; "pendiente de enviar" visible) |
| GET `billetera` · POST `billetera/gasto` | R `chofer_billetera` · O `viaje.gasto` |
| GET `articulo/precio-historico` (devolución de mercadería vieja) | `comprados` replicados en la ficha; nunca facturado ⇒ **L** (precio vigente) o carga manual sin señal |
| `/api/clientes/buscar` + saldo (cobro conjunto) | R `chofer_clientes` (todos los activos con saldo); búsqueda LOCAL |
| `/api/articulos/buscar` (devolución) | R `chofer_articulos` (delta `articulos`, = catálogo vendible del vendedor); búsqueda LOCAL |
| cuentas bancarias (transferencias) | R `chofer_catalogos` (nuevo GET `/api/chofer/cuentas-bancarias`, `requireAuth`) |
| `/api/pagos-clientes/ocr` (cheques) · `/api/chofer/billetera/gasto/ocr` (tickets) | **L** en segundo plano / **L** (sin señal el gasto se carga a mano) |
| `/api/bcra/deudor/*` | O `bcra.consultar` (ya admitía chofer) |
| PDF de remitos | **L** (redirige a la URL firmada, se abre fuera de la app) |
| PDF de la hoja de ruta | no está en la app (la hoja ES la pantalla del viaje; el PDF lo imprime oficina) |

### Depósito ✅ (implementado — detalle en §17)
| Endpoint web | Tablas | Estrategia en la app |
|---|---|---|
| GET `pedidos` · POST `picking` (abrir) | pedidos, pedidos_detalle, picking_sesiones, picking_items | R `deposito_pedidos` (delta) · O `picking.abrir` |
| PATCH/POST `picking/item` | pedidos_detalle, picking_items, picking_sesiones, kardex, listas_precio | O `picking.item` (absoluto, renglón de un solo operario) · O `picking.cerrar` (idempotente) |
| GET `picking?q=` (búsqueda) · `buscarArticulosDeposito` | articulos | búsqueda LOCAL sobre R `deposito_articulos` (delta) |
| GET/POST/PATCH `recepciones` | ordenes_compra(_detalle), recepciones, recepciones_items, articulos, movimientos_stock, kardex | R `deposito_recepciones` · O `recepcion.iniciar` / `.conformidad` / `.item` (absoluto) / `.cerrar` (idempotente) |
| `/api/recepciones/[id]/ocr` (POST/DELETE) | recepciones_documentos + IA | **L** (foto + OCR): `api.postForm` / `api.delete`, deshabilitado sin señal |
| `/api/transportes`, proveedores, tipos de bulto/fracción | transportes, proveedores, tipos_* | R `deposito_catalogos` |
| GET/POST `devoluciones` | devoluciones(_detalle), articulos, movimientos_stock | R `deposito_devoluciones` · O `devolucion.recibir` (idempotente) |
| server actions `lib/actions/deposito` (stock, datos, INEXISTENTE, listados, adyacente) | articulos | R `deposito_articulos` + O `stock.ajustar` / `articulo.datos` (CAS por campo) / `articulo.inexistente`; listados y anterior/siguiente calculados localmente |
| GET/POST `ajustes-stock` | — | no los usa ninguna pantalla web hoy: sin portar. (POST `recepciones/documento` se retiró el 17/11: nadie lo llamaba; las fotos van por `/api/recepciones/[id]/ocr`.) |
| `/api/articulos/estado` (GET dado de baja por código · POST reactivar) | articulos, articulos_estado_historial | **L** `GET /api/mobile/deposito/articulo-baja` · O `articulo.reactivar` (idempotente, origen `app_deposito`) |

---

## 10. Cambios de backend

**Hechos en esta sesión** (retrocompatibles; `npm run build` del ERP pasa):
- `lib/supabase/server.ts`: soporte Bearer. `lib/supabase/middleware.ts`: CORS para apps.
- `lib/pricing/{resolver,motor,vigencia,isomorfico,cargar-insumos}.ts`; `lib/actions/pedidos.ts` usa el resolver extraído y el motor en los previews (mismas salidas).
- `app/api/mobile/*`, `lib/mobile/*`, `app/api/precios-programados`, `app/tablas/precios-programados`.
- Migración `supabase/migrations/20260918_mobile_fundacion.sql` — **aditiva, idempotente, verificada con el parser de Postgres (libpg_query)**. Crea: `mobile_cambios` (+ trigger en articulos, articulos_descuentos, listas_precio, listas_precio_reglas, clientes, bonificaciones, cliente_proveedor_condicion, cliente_marca_condicion, precios_programados), `precio_insumos_historial` (+ trigger y versión base), `precios_programados` + `aplicar_precios_programados()`, `mobile_idempotencia`, `mobile_dispositivos`, `mobile_alertas_integridad`, `mobile_pruebas_sync`. Los triggers **nunca** bloquean una escritura del ERP (EXCEPTION → WARNING). Si hay pg_cron, agenda la materialización (cada minuto) y la purga (diaria).

**Sesión Depósito** (retrocompatibles; la web `/deposito` usa las mismas funciones y devuelve lo mismo):
- `lib/deposito/{picking,recepciones,devoluciones,articulos,bonificados}.ts`: lógica extraída de
  las routes y server actions. `bonificados.ts` es puro y lo importa la app (`@gm/deposito`).
- Picking: el renglón se **reclama antes** de escribir la cantidad (`ux_picking_items_renglon`,
  23505 ⇒ "Ya lo preparó X"); cerrar dos veces = una. Recepción: finalizar con candado por
  `fecha_fin` + guarda por kardex (reintentar nunca duplica stock); get-or-create de la tanda.
  Devolución: confirmar idempotente (guarda por `movimientos_stock`).
- `lib/mobile/sync/deposito.ts` (5 datasets), `lib/mobile/outbox/deposito.ts` (11 handlers),
  `lib/mobile/outbox/tipos.ts`. Motor: `DatasetDef.requiereLogDe` (delta solo si el trigger existe).
- Migración `supabase/migrations/20260919_mobile_deposito.sql` — **aditiva, idempotente, APLICADA
  en producción (18/09/2026)**: triggers de log en pedidos, pedidos_detalle, ordenes_compra,
  recepciones, recepciones_items, devoluciones + tabla `deposito_ajustes_movil`. La app funciona
  sin ella (snapshot + refresco periódico de 45 s); con ella la cola se entera en segundos.
- `typecheck:movil`: `lib/deposito/`, `app/api/deposito/` y `lib/actions/deposito.ts` pasan al alcance en cero.

**Sesión Vendedor** (retrocompatibles; la web `/vendedor` usa las mismas funciones y devuelve lo mismo):
- `lib/vendedor/{ficha-cliente,detalle-pedido,bonificaciones,comprados,habituales,comisiones-detalle}.ts`:
  lógica extraída de las routes (la route llama a la misma función). `lib/vendedor/isomorfico.ts`
  = frontera de lo que importa la app (`@gm/vendedor`: orden de listados, búsqueda local, estados; desde 16/12 también pasos de cantidad, árbol y colores del catálogo, compartidos con el mostrador del ERP: docs/PEDIDOS-MOSTRADOR.md).
- `lib/mobile/sync/vendedor.ts` (8 datasets), `lib/mobile/outbox/vendedor.ts` (12 handlers),
  `lib/mobile/contexto-captura.ts` (precios a la captura; ver §18), `lib/mobile/uuid.ts`.
- `lib/actions/pedidos.ts`: sus 6 helpers de LECTURA de insumos consultan `capturaActual()`.
  Sin contexto (toda la web) devuelven lo de siempre; el contexto solo lo abre el handler del
  outbox (AsyncLocalStorage: un cliente remoto no lo puede fijar).
- POST `/api/vendedor/clientes`, `/api/vendedor/viajes`, `/api/viajante/devolucion`: aceptan un
  `id` (UUID) opcional generado en el equipo. Motor de sync: `DatasetDef.porIds` + `?ids=`.
- `precios-integridad.ts`: un cliente creado DESPUÉS de la vigencia (alta offline) usa su ficha actual.
- Migración `supabase/migrations/20260921_mobile_vendedor.sql` — **aditiva, idempotente,
  OBLIGATORIA para enviar pedidos desde la app**: `pedidos.movil_local_id UUID` + índice UNIQUE
  parcial. Sin ella el pedido queda PENDIENTE en el equipo (nada se pierde) hasta aplicarla.
- `lib/cobranzas/errores.ts` + 422 en `/api/viajante/cobro` (POST/DELETE) para rechazos de negocio (§18).
- `typecheck:movil`: `lib/vendedor/`, `app/api/vendedor/`, `app/api/viajante/cobro/`, `lib/cobranzas/{crear,errores}.ts` y `lib/actions/cobranzas.ts` pasan al alcance en cero.

**Sesión Chofer** (retrocompatibles; la web `/chofer` usa las mismas funciones y devuelve lo mismo):
- `lib/viajes/cliente-viaje.ts`: `cargarClienteViaje` (extraída de GET `cliente/[clienteId]`, la route la llama) y
  `cargarCuentaCobro` (las 4 consultas que `components/pagos/ComprobantesSelector` hacía con supabase-js desde el navegador).
- `lib/viajes/chofer.ts`: `iniciarViajeSiDespachado` + `HEADER_SIN_INICIAR`. GET `viaje/[id]` inicia el viaje solo si NO viene ese
  header (la réplica descarga, no abre: el inicio lo manda la app como `viaje.iniciar`, con o sin señal, igual que abrir la hoja en la web).
- POST `viaje/[id]/cobro` y DELETE `cobro/[pagoId]`: rechazo de negocio de la RPC (`ErrorReglaCobranza`) ⇒ **422** `regla_negocio` (antes 500:
  la app lo reintentaría para siempre y trabaría el FIFO; mismo arreglo que `/api/viajante/cobro`). La web ya trataba todo `!res.ok` igual.
- POST `viaje/[id]/devolucion`: acepta `id` (UUID del equipo); si ya existe devuelve la existente (`dedup`).
- Nuevo GET `/api/chofer/cuentas-bancarias` (`requireAuth`): cuentas destino para transferencias. Lo usa la app y el cobro web del chofer.
- `lib/mobile/sync/chofer.ts` (7 datasets), `lib/mobile/outbox/chofer.ts` (7 handlers), `lib/mobile/outbox/rutas.ts` (`llamarRuta`/`llamarGET`
  compartidos: los handlers del vendedor pasaron a importarlos), `enParalelo` exportado de `sync/vendedor.ts`.
- Sin migraciones: `viajes_gastos.idempotency_key` y el `id` de `devoluciones` ya alcanzan. `chofer_viajes` no es delta (la hoja de ruta se
  recalcula entera; refresco parcial por id + parche tras cada operación).
- `typecheck:movil`: `app/api/chofer/` entero y `lib/viajes/cliente-viaje.ts` pasan al alcance en cero.

**Sesión Precios y descuentos (06/10/2026, rama `precios-descuentos`)** — solo servidor/ERP; la APK vendedor instalada (≤ 0.2.3) sigue funcionando sin recompilar:
- **Condiciones congeladas**: el pedido guarda la ficha comercial con la que se tomó (`pedidos.condiciones_cliente`, `precios_al`) y TODAS sus condiciones por proveedor/marca en `pedido_*_condicion`. Cambiar la ficha ya no re-precia pedidos tomados (se eliminó `repreciarPedidosAbiertosCliente`; las rutas `/api/vendedor/cliente/[id]` y `.../bonificaciones` responden `pedidos_repreciados: 0`). Todo lo que se haga sobre el mismo pedido usa sus condiciones y los precios a `precios_al` (mismo mecanismo de captura: `lib/pedidos/condiciones-pedido.ts`). "Repreciar" (ERP) lleva un pedido a precios de hoy.
- **Resolver** (`lib/pricing/resolver.ts`): el método/lista "solo este pedido" GANA sobre la ficha por segmento; una condición por proveedor/marca con lista/método vacío HEREDA. La APK ≤ 0.2.3 tiene la regla vieja: el handler `pedido.crear/editar` fija por segmento el valor de la ficha para esas versiones (`lib/vendedor/compat-apk.ts`) ⇒ mismo precio que vio el vendedor, cero alertas.
- **Contado** como condición (ficha/segmento/proveedor/marca/pedido: `bonificaciones.tipo='contado'`, `*_condicion.contado`, `bonif_pedido.contado`, `pedidos_detalle.contado`). Al facturar sale la NC/REV del 10% de esos comprobantes.
- **Cobro contado (07/10, reemplaza la regla del 01/10)**: la NC es SIEMPRE el 10% del TOTAL del comprobante y una sola vez, aunque el cobro pague una parte (`ncContadoComprobante`; `bonif-pendiente.ts`, `post-confirmacion.ts` sin fracción, proyección de `saldo.ts`). Las APK instaladas estiman en pantalla con la regla vieja: en un pago PARCIAL el equipo pide cobrar de más; el excedente queda a cuenta del cliente (no se pierde). Corregir en las APK nuevas (vendedor `Cobrar.tsx`, chofer `datos/cuenta-cobro.ts`).
- **Mercadería bonificada por cupo** (`pedidos_detalle.bonif_merc_origen/_pct`, `calcularBonificadosPorCupo` en `lib/deposito/bonificados.ts`): el picking recalcula por cupo y fija al cerrar; un cupo sin artículos bloquea la facturación. La APK depósito instalada sigue mostrando la estimación vieja (`calcularBonificados`), solo visual: el servidor manda.
- **Listas permitidas en la app**: Neco + la que impone cada viajante del usuario (`session.listasPermitidas`); `catalogos-ficha` ya filtra (dato del servidor) y el outbox rechaza otra lista.
- **Sin lista no hay pedido**: `createPedido` lanza `ErrorReglaPedido` (el outbox lo convierte en rechazo, nunca reintento).
- **Pendiente para la APK vendedor nueva** (semana del 13/10): descuento general, condiciones por proveedor/marca, contado al tomar el pedido, elegir artículos de mercadería por cupo, método/lista por segmento, regla "sin precio base, sin precio" en `calculator.ts` (hoy calcula desde el costo: 6 artículos activos), y el motor con la precedencia nueva (al subir `version` a ≥ 0.3.0 la compatibilidad deja de aplicarse sola).

**Pendientes por sesión de app**:
- Pantalla de admin para `mobile_alertas_integridad` y `mobile_dispositivos` (revocar equipo).
- Si pg_cron no está habilitado: habilitarlo (Database → Extensions) y re-correr el bloque de jobs de la migración.

---

## 11. Lector de códigos

- **Keyboard wedge** (modo de fábrica): `useLector({ onCodigo })` en la pantalla;
  `DetectorWedge` distingue la ráfaga del lector (≤ 60 ms entre teclas) del tecleo
  humano; funciona sin input enfocado. Si hay un input enfocado, el input recibe el
  texto (búsqueda manual).
- **Broadcast intent**: plugin nativo `GmLector` (`mobile/packages/capacitor-lector`).
  Default `android.intent.ACTION_DECODE_DATA` / extra `barcode_string`; si el
  firmware usa otros, `configurarBroadcast(accion, extra)` (queda persistido).
- `esQrOUrl()` descarta QR/URLs escaneados por error; `lecturaOk()`/`lecturaError()`
  dan beep + vibración (mismos tonos que la web).
- **Estado en el equipo**: ✅ confirmado por el dueño el 23/09/2026: el NuStar 65-sp
  tiene lector físico funcionando dentro de la app Depósito (keyboard wedge). La nota
  anterior ("sin servicio de escaneo") era por un equipo mal configurado en la Sesión 0.

---

## 12. Hardware y performance

NuStar 65-sp medido por adb: Android 14 (API 34), 720×1600 @ 320 dpi (360×800 dp),
arm64-v8a, 5,7 GB RAM, WebView 127. **minSdk 26** (margen para equipos de reemplazo,
sin costo), **target/compileSdk 36** (Capacitor 8).
Presupuestos: arranque en frío < 3 s (medido 0,44 s) · listas largas con
`<ListaVirtual>` (tanstack virtual) · sin transiciones/animaciones (CSS global las
anula) · objetivos táctiles ≥ 44 px · vertical fijo.

---

## 13. Toolchain, build y distribución

### Entorno (Windows 11, reproducir desde cero)
1. **Node 22** (probado 22.21; react-router 8 pide ≥ 22.22 solo como aviso).
2. **Android Studio** (trae el JDK 21 en `C:\Program Files\Android\Android Studio\jbr`)
   y desde su SDK Manager: *Android SDK Platform 36*, *Build-Tools 36*, *Platform-Tools*.
   SDK en `%LOCALAPPDATA%\Android\Sdk`.
3. Los scripts detectan JDK y SDK solos (`scripts/entorno.mjs`); si están en otro
   lugar: `JAVA_HOME` y `ANDROID_HOME`. `adb` está en `%LOCALAPPDATA%\Android\Sdk\platform-tools`
   (no hace falta agregarlo al PATH).
4. `cd mobile && npm install`.
5. Keystores (una vez por máquina de build): `npm run keystores` → crea
   `%USERPROFILE%\.gm-keystores\{vendedor,chofer,deposito}.jks` + `.properties`
   (alias `gmvendedor`/`gmchofer`/`gmdeposito`). **Nunca al repo. Hacer backup**: sin
   ellos no se puede actualizar una app instalada (habría que desinstalar en cada
   equipo). El keystore del APK viejo de chofer (`com.gm.chofer`, alias `gmchofer`)
   **no estaba en esta máquina**: se generó uno nuevo.
6. Linux/WSL: mismo flujo con `ANDROID_HOME`/`JAVA_HOME` exportados.

### Build
```bash
cd mobile
npm run build:apks -- --notas "Descripción del cambio"                 # las 3, patch+1
npm run build:apks -- --apps chofer --bump minor --notas "Cobros offline"
npm run build:apks -- --apps chofer --debug                             # APK debug
```
Por app: typecheck → `vite build` → `cap sync android` → `gradlew assembleRelease` →
`apksigner verify` → `dist-apks/<app>-v<versionName>.apk`. `versionCode` +1 siempre;
`versionName` según `--bump`; entrada nueva en `apps/<app>/CHANGELOG.md`. Commitear
`version.json` y `CHANGELOG.md` después de publicar.

### Instalar / actualizar en el handheld
```bash
"%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe" install -r dist-apks\chofer-v0.1.1.apk
```
(o copiar el APK al equipo y abrirlo). Actualizar encima conserva sesión, réplica y
outbox. Un APK firmado con otra clave (como el `com.gm.vendedor` v1.1 viejo, ya
desinstalado del NuStar el 18/09) hay que desinstalarlo antes de instalar el nuevo.

### Probar contra un Next local (sin desplegar)
```bash
# terminal 1 (raíz del repo, con .env.local)
npm run dev
# terminal 2
adb reverse tcp:3000 tcp:3000
cd mobile/apps/chofer
set VITE_API_BASE=http://localhost:3000&& set GM_DEV_HTTP=1&& npx vite build && npx cap sync android
cd android && gradlew assembleDebug && adb install -r app/build/outputs/apk/debug/app-debug.apk
```
(el APK debug usa otra firma: desinstalar el release antes, y viceversa).

### Diagnosticar un equipo YA instalado sin borrarle los datos
```bash
cd mobile && npm run build:apks -- --apps deposito --devtools --notas "diagnostico"
adb install -r ..\dist-apks\deposito-v0.2.2.apk        # misma firma ⇒ conserva outbox y réplica
adb forward tcp:9222 localabstract:webview_devtools_remote_<pid de la app>
curl http://127.0.0.1:9222/json                        # y hablar CDP por el webSocketDebuggerUrl
```
`--devtools` es lo único que pone `GM_DEBUG_WEBVIEW=1`; `build-apks.mjs` la borra del
entorno en cualquier otro build, igual que `GM_DEV_HTTP`. **Siempre recompilar e instalar
después un release limpio** (se verifica con `cat /proc/net/unix | grep webview_devtools`:
no debe aparecer el pid de la app). Así se leyó la réplica del NuStar para confirmar que
`imagen_url` había llegado.

**Pantalla blanca después de que Android actualiza el WebView** (visto el 22/09/2026):
la app abre, el proceso queda al 0 % de CPU, el renderer no responde ni a CDP y el
logcat solo muestra `cr_ChildProcessConn: Failed to establish the service connection`
con dos `versionName` distintos de `com.google.android.webview`. **No es la app: se
arregla reiniciando el equipo** (no hace falta borrar datos ni reinstalar).

### Cómo publicar una actualización (ciclo del mes de prueba: 4-5 releases por app)

1. **Rama**: trabajar en la rama de la app (`apk-deposito`, …) partiendo de `main` al día.
2. **Cambiar y probar sin backend**: `node mobile/scripts/mock-deposito.mjs` +
   `VITE_API_BASE=http://localhost:3999` (`apps/deposito/.env.development.local`) +
   `npm run dev:deposito` → http://localhost:5175 (cualquier email, contraseña "x").
   El mock tiene idempotencia real y atajos (`/__mock/red?on=0&usuario=juan`,
   `/__mock/urgente?id=p1`, `/__mock/estado`) para repetir las pruebas de ruta,
   interrupción y concurrencia en minutos.
3. **Chequeos obligatorios**: `cd mobile && npm test` y, en la raíz, `npm run typecheck:movil`.
4. **¿El cambio toca el servidor?** (`lib/`, `app/api/`, migraciones) ⇒ primero se
   mergea a `main` **con OK del dueño** y se espera el deploy; recién después se
   reparte el APK. Una app nueva contra un servidor viejo ve "Operación desconocida"
   (queda rechazada, nada se pierde); un servidor nuevo con apps viejas funciona siempre
   (los cambios de protocolo son aditivos).
5. **Build**: `cd mobile && npm run build:apks -- --apps deposito --notas "qué cambió, en palabras del operario"`
   (`--bump patch` por defecto: arreglos; `--bump minor`: función nueva). Sale
   `dist-apks/deposito-v<versión>.apk`, firmado y verificado.
6. **Completar `apps/<app>/CHANGELOG.md`** (el script deja una línea) y commitear
   `version.json` + `CHANGELOG.md`. Push de la rama.
7. **Instalar encima** en cada handheld: `adb install -r dist-apks\deposito-v<versión>.apk`
   (o copiar el APK y abrirlo). Conserva sesión, réplica y operaciones sin enviar.
   Nunca desinstalar para actualizar: se perdería el outbox pendiente.
8. **Verificar en el equipo**: abre sin login, el contador ⇪ sigue igual, la versión
   nueva figura al pie del inicio.
9. Si algo sale mal: reinstalar el APK anterior **no** funciona encima (Android no deja
   bajar de versionCode): se publica un patch nuevo con el arreglo.
10. **Equipos lejos de la oficina**: en vez del paso 7, `npm run publicar:apk` (ver
    "Actualización desde la app", abajo): el operario toca ACTUALIZAR → INSTALAR.

### Actualización desde la app (17/11/2026)
Para los NuStar que no pasan por la oficina (500 km, gente grande, sin WhatsApp): cada
app se actualiza sola con **dos toques: ACTUALIZAR (en el inicio) → INSTALAR (cartel de
Android)**. Las tres apps, mismo código en `@gm/core`.

**Flujo**
1. La app pregunta `GET /api/mobile/actualizacion?app=X` (`app/api/mobile/actualizacion`)
   **al abrir, al volver a primer plano y cada 30 min**, solo con señal y sesión
   (`core/src/actualizacion/actualizador.ts`; entre dos consultas automáticas ≥ 1 min).
   Manda su versionCode en el header `X-App-Version-Code` (`__APP_VERSION_CODE__` lo
   inyecta `vite.app.ts` desde `version.json`, igual que Gradle).
2. El servidor compara contra la última fila de `mobile_versiones` de esa app
   (`lib/mobile/actualizacion.ts` → `elegirActualizacion`: la más nueva; es
   **obligatoria** si alguna de las que le faltan al equipo lo es) y devuelve
   `{hay, version_name, version_code, notas, obligatoria, tamano_bytes, sha256, url}`
   (`RespuestaActualizacion` en `lib/mobile/contrato.ts`). `url` = URL **firmada** del
   bucket privado `apks` que vence en 15 min: el APK nunca pasa por Vercel (4,5 MB).
   De paso registra el equipo (`mobile_dispositivos.app_version` + `app_version_code`).
3. Hay versión nueva ⇒ `<FranjaActualizacion />` (`core/src/ui/actualizacion.tsx`) **solo
   en el inicio** de cada app — nunca en medio de un pedido, un cobro o un picking.
   Letra grande, un botón por paso. "Más tarde" la esconde hasta el próximo arranque;
   si es obligatoria no se puede cerrar.
4. ACTUALIZAR: si Android todavía no dejó instalar ("instalar apps desconocidas"), pantalla
   "Tocá PERMITIR y volvé" que abre el ajuste **de esta app**; al volver a primer plano
   sigue sola. Después pide una URL fresca, baja el APK con barra de progreso, verifica el
   **sha256** y abre el instalador de Android (`REQUEST_INSTALL_PACKAGES` en los tres
   manifests). Si el operario cancela el cartel, al volver queda el botón para reintentar.
5. Errores sin texto técnico: "No se pudo bajar la actualización. Probá con señal.",
   "La actualización llegó incompleta. Probá de nuevo con señal.", "No se pudo abrir el
   instalador. Avisá a la oficina."
6. Instalar encima (misma firma) conserva sesión, réplica y outbox (es lo mismo que
   `adb install -r`).

**Nativo**: plugin propio `GmArchivos` (`mobile/packages/capacitor-archivos`; ahora también
en depósito): `puedeInstalar`, `abrirPermisoInstalar`, `descargarApk` (baja a
`cache/actualizacion/`, evento `progresoDescarga`, verifica el sha256 en Java y borra el
archivo si no coincide) e `instalarApk` (ACTION_VIEW `application/vnd.android.package-archive`
por el FileProvider que ya existía). En el navegador (desarrollo) baja y verifica con
`fetch` + `crypto.subtle`, pero no instala.

**Publicar** (separado del build a propósito: compilar NO publica)
```bash
cd mobile
npm run build:apks -- --apps vendedor --notas "qué cambió"     # compila y sube versionCode
npm run publicar:apk -- --app vendedor --notas "Arreglos del cobro"           # opcional
npm run publicar:apk -- --app chofer --obligatoria --notas "Cambio necesario"  # no se puede posponer
```
`scripts/publicar-apk.mjs` toma `dist-apks/<app>-v<versión>.apk` (la versión de
`apps/<app>/version.json`), lo sube a `apks/<app>/<app>-v<versión>-<code>.apk` con la
service key de `.env.local` (nunca commiteada, nunca en el APK) e inserta la fila en
`mobile_versiones` (sha256, tamaño, notas, obligatoria, quién). Rechaza un versionCode
igual o menor al último publicado.

**Revertir**: Android no deja instalar un versionCode menor. Se vuelve al código de la
versión anterior (`git checkout` del tag/commit), se compila (el build sube el
versionCode) y se publica: los equipos la ven como "versión nueva".

**Seguimiento**: ERP → Ajustes → **Equipos y apps** (`/admin/equipos`, solo admin): equipo,
usuario, app, versión instalada ("al día" / "sin actualizar" contra la última publicada) y
última conexión.

**Migración**: `supabase/migrations/20261117b_mobile_versiones.sql` (tabla
`mobile_versiones`, columna `mobile_dispositivos.app_version_code`, bucket privado
`apks`). Idempotente. Sin aplicarla las apps siguen normales (no hay nada publicado).

**Probar sin backend**: los tres mocks atienden `/api/mobile/actualizacion`
(`scripts/mock-actualizacion.mjs`). `POST /__mock/actualizacion?code=99&nombre=9.9.9`
publica una versión (`&obligatoria=1`, `&corrupto=1` para probar el sha256, `&off=1`
la saca); `/__mock/apk` manda un "APK" de 2 MB de a poco para ver la barra.

### Hacer sonar un equipo (20/11/2026)
En el depósito los NuStar se pierden entre la mercadería: se los hace sonar desde el ERP
(Ajustes → **Equipos y apps**, 🔔 HACER SONAR / DETENER, solo admin) o desde la app depósito
(inicio, abajo de todo: **"Buscar el equipo de un compañero"** → `/buscar-equipo`, solo
equipos de depósito). Funciona con la app CERRADA y la pantalla APAGADA.

**Cómo llega**: Firebase Cloud Messaging, mensaje de **datos** de prioridad alta
(`{ tipo: "sonar", mensaje: "Te busca <nombre>" }` / `{ tipo: "detener" }`). Lo recibe el
servicio nativo `GmAlarmaMensajes` (plugin propio `mobile/packages/capacitor-alarma`, en las
tres apps), sin el WebView. `AlarmaServicio` (servicio en primer plano, tipo mediaPlayback)
suena con `USAGE_ALARM` a todo volumen del canal de alarma un sonido PROPIO
(`res/raw/gm_alarma.wav`, sirena de 2 tonos sintetizada por `capacitor-alarma/scripts/generar-sonido.mjs`:
el NuStar no tiene tono de alarma que se pueda abrir; si falla, alarma → llamada → notificación
del sistema, log `GmAlarma: sonido: …`) (sale aunque el equipo esté en
silencio; con "no molestar" si Android deja pasar alarmas), vibra, prende la pantalla con
`AlarmaActivity` ("¡Te están buscando! — TOCÁ PARA APAGAR", encima del bloqueo) y corta a
los 60 s, al tocar, con APAGAR en la notificación o con "detener". Restaura el volumen.

**Token**: `core/src/platform/alarma.ts` (`RegistroAlarma`) pide el token al plugin y lo
manda a `POST /api/mobile/dispositivos/token` al iniciar sesión, al volver la señal y cuando
Firebase lo cambia (solo si cambió; si el servidor no lo guardó, reintenta). Se guarda en
`mobile_dispositivos.fcm_token`. **Permiso**: `<AvisoPermisoAvisos />` en el inicio de las
tres apps explica en simple y pide POST_NOTIFICATIONS (Android 13+); "Ahora no" lo esconde
hasta que se vuelva a abrir la app.

**Servidor**: `POST /api/mobile/dispositivos/[device_id]/sonar|detener` `{ app }` (sesión del
ERP o bearer de la app; `puedeSonar`: admin a cualquiera, depósito solo a depósito) →
`lib/mobile/fcm.ts` (FCM HTTP v1; cuenta de servicio SOLO en la variable de entorno
`FIREBASE_SERVICE_ACCOUNT_JSON`, el JSON entero, en Vercel; sin ella: "Falta configurar
Firebase" y nada se rompe). Registro en `mobile_sonar_log` (quién, qué equipo, cuándo, desde
dónde, qué contestó Firebase). `GET /api/mobile/dispositivos` = lista de la app depósito.
Sin token, el ERP y la app dicen por qué: "Nunca inició sesión en este equipo" o "Todavía no
actualizó la app (o no dio permiso de avisos)".

**Configuración**: proyecto Firebase con las 3 apps (com.gm.vendedor / chofer / deposito);
`google-services.json` en `mobile/firebase/` (**fuera del repo**, `.gitignore`; otra ruta con
`GM_GOOGLE_SERVICES_JSON`): `build-apks` lo copia a `android/app/` de cada app (el
`build.gradle` ya aplica google-services si existe). Sin el archivo el APK compila y avisa
"no va a poder sonar". Migración `supabase/migrations/20261120_mobile_sonar_equipo.sql`
(`fcm_token`, `fcm_token_at`, tabla `mobile_sonar_log`), idempotente.

**Probar**: en depósito, "Buscar el equipo…" → el propio equipo tiene **PROBAR ACÁ** (suena
sin servidor ni Firebase: prueba el sonido, la vibración y el aviso). Mocks:
`scripts/mock-sonar.mjs` (lista con un equipo sin token; `/__mock/sonar` muestra lo pedido).

### Actualización OTA del bundle (propuesta, no implementada)
Viable sin infra paga: `@capgo/capacitor-updater` en modo **self-hosted**
(open source): el build sube `dist.zip` a Supabase Storage (bucket público de solo
lectura) o a `public/` del ERP con un `latest.json` por app; la app lo descarga en
segundo plano y lo aplica al próximo arranque (rollback automático si no arranca).
Solo sirve para cambios de JS/CSS (no plugins nativos). Para el mes de prueba,
reinstalar APK es suficiente; si se implementa, firmar los bundles (el plugin
soporta encriptación con clave propia).

---

## 14. Pruebas

> **Regla del dueño (28/09/2026) sobre la base de producción:** TODO es dato de prueba, salvo los
> **comprobantes fiscales** (jamás se tocan) y las tablas de **artículos, proveedores y clientes**.
> No preguntar si un dato es real: ante la duda, es prueba (con la excepción fiscal). Las
> limpiezas siguen siendo por id, con foto antes/después, y los pagos confirmados se revierten
> por el circuito formal (`cobranza_anular`), no borrando filas.

- `cd mobile && npm test` — invariantes de réplica (R1–R6), outbox (O1–O8), backoff,
  lector wedge, botón atrás, motor de precios (casos dorados + isomorfismo
  dispositivo/servidor + vigencia programada) y frontera del paquete de precios.
- **`npm run typecheck:movil` (raíz) — CHEQUEO OBLIGATORIO**, antes de cada commit
  y de pedir cualquier merge a `main`. Falla si:
  1. hay **cualquier** error de tipo en el **alcance móvil**
     (`scripts/typecheck-movil.alcance.json`: `lib/pricing/`, `lib/mobile/`,
     `lib/supabase/`, `lib/actions/pedidos.ts`, `app/api/mobile/`, precios
     programados y los endpoints chofer/vendedor corregidos);
  2. algún archivo del resto del repo tiene **más** errores que su base
     (`scripts/typecheck-movil.base.json`: 76 errores preexistentes en 36 archivos; la
     base **solo puede bajar**);
  3. el `tsc` del ERP **aborta** (sin memoria, señal, exit inesperado): nunca cuenta
     como verde;
  4. el typecheck `strict` de `mobile/` (core + 3 apps) tiene errores.

  **Reglas para las sesiones:**
  - Todo archivo del ERP que la sesión cree o modifique se agrega a
    `scripts/typecheck-movil.alcance.json` **en el mismo commit** (queda protegido en
    cero de ahí en más). Si arrastraba errores viejos, se arreglan ahí.
  - Si la base baja (se arregló algo viejo): `npm run typecheck:movil --
    --actualizar-base` y commitear el JSON. Nunca editar la base a mano para subirla.
  - Tarda ~1 min (tsc completo con 8 GB de heap; lo configura el script).
  - Verificado que detecta el incidente real: quitar el import de
    `limpiarCentinela` en `pedidos.ts` ⇒ ✗ con los 7 usos; un error nuevo fuera del
    alcance ⇒ ✗ "la base solo puede bajar".
- Typecheck solo de las apps: `cd mobile && npm run typecheck` (ya incluido arriba).
- ERP: `npm run build` en la raíz debe seguir pasando.
- Aceptación en equipo (checklist): ver §15.

---

## 15. Estado

> **SESIÓN 0 (FUNDACIÓN): CERRADA Y VALIDADA EN PRODUCCIÓN — 18/09/2026.**
> En `main` desde el merge `b5a08ce` + hotfix `c3b0978` (deploy gmv2.vercel.app).
> Las sesiones por app arrancan desde `main`.

Leyenda: ✅ hecho y verificado · 🟡 hecho, sin verificar en real (motivo indicado) ·
⏳ trabajo de las sesiones por app.

| Ítem | Estado |
|---|---|
| Auditoría (endpoints→tablas, subpantallas, cambios de backend, riesgos) | ✅ (§8, §9, §10, §16) |
| Workspace `mobile/` con 3 proyectos Capacitor (`com.gm.vendedor/chofer/deposito`) | ✅ compilan; typecheck strict limpio |
| Motor offline: réplica + outbox + sincronizador + reloj, con tests | ✅ 128 tests (core + depósito + vendedor + chofer); validado en equipo |
| Motor de precios isomórfico extraído, ERP usando el mismo código | ✅ en producción (preview verificado por el dueño + flujos de pedido probados) |
| Migración `20260918_mobile_fundacion.sql` | ✅ aplicada en producción; log de cambios, idempotencia e historial verificados en vivo |
| Vigencia programada (ERP + dispositivo + materialización) | ✅ probada en producción: aplicada por **pg_cron** a la hora exacta (ver abajo) |
| Historial de insumos | ✅ versión cerrada/abierta exactamente en la vigencia programada |
| Re-verificación de precios de pedidos offline (`verificarPreciosCapturados`) | 🟡 tests ✅; cableada en `pedido.crear` / `pedido.editar`; se ejercita en real al probar la app Vendedor contra el backend |
| Auth de dispositivo (Keystore, refresh, revocación) + Bearer en servidor | ✅ en equipo y **contra producción** (chofer v0.1.1 release) |
| Navegación: convención + hooks + botón atrás | ✅ en equipo |
| Lector: wedge + broadcast (plugin nativo) | ✅ lector físico del NuStar funcionando en la app Depósito (confirmado 23/09/2026) |
| Pipeline de build firmado + keystores + CHANGELOG | ✅ las 3 apps v0.1.1 (versionCode 2) firmadas y verificadas |
| Chofer v0.1.1 **release** en el NuStar contra gmv2.vercel.app | ✅ login, viajes reales, reloj 2 s de desfasaje |
| Vendedor viejo v1.1 (`com.gm.vendedor`, otra firma) | ✅ desinstalado del NuStar |
| **App Depósito completa** (Sesión 3) | ✅ **CERRADA 18/09/2026**: en `main` (merge `3862a9a`), migraciones aplicadas, APK `deposito-v0.2.0` en el NuStar, checklist contra producción superado y base verificada idéntica (§17). Pendientes del mes de prueba: §17 |
| **App Vendedor completa** (Sesión 1) | ✅ **CERRADA 23/09/2026**: en `main`, migración aplicada, `vendedor-v0.2.2` en el NuStar, checklist contra producción superado (§18) |
| **App Chofer completa** (Sesión 2) | ✅ **CERRADA 01/10/2026**: en `main` (merge `c7cf303`), `chofer-v0.2.2` en el NuStar, pasada final superada (§19). Historia: 🟡 **CÓDIGO LISTO 23/09/2026** en la rama `apk-chofer`: datasets, handlers, pantallas, 16 tests de overlay, prueba de ruta/interrupción/reconexión superada contra el mock, APK `chofer-v0.2.0` firmado con el keystore de la fundación. **Pendiente**: OK del dueño para mergear a `main` (toca `app/api/chofer/*`), deploy, y checklist contra producción en el NuStar (§19) |

### Validación en producción (18/09/2026)

| Prueba | Resultado |
|---|---|
| Deploy del merge | ✅ activo ~165 s después del push; rutas públicas/protegidas sanas; CORS de apps OK |
| Precio programado de prueba (SKU 100651, inactivo, sin pedidos): 4576.174634 → 4800, vigencia 11:38:00 | ✅ aplicado **11:38:00.07** por pg_cron (70 ms, sin ningún dispositivo logueado); historial `2998` cerrado y `4781` abierto a las 11:38:00; log `seq 8` |
| Reversión | ✅ precio de nuevo en **4576.174634**; programado, versiones de historial y log de la prueba borrados; historial original `2998` reabierto. Único rastro no reversible: `articulos.updated_at` = 18/09 11:38 (lo fija un trigger) |
| Chofer v0.1.1 release contra producción | ✅ login, viaje activo y últimos viajes reales |
| Flujos de pedido tras el hotfix (clientes/pedidos TEST-FUNDACION, luego borrados) | ✅ importación IA, pedido desde ERP, ítem bonificado, módulo vendedor web (comisión 5 % correcta) |
| Datos de prueba | ✅ 0 residuos (verificado por id y por texto). Números de pedido 001554–001556 consumidos (saltos en la numeración) |

**Incidente post-merge (resuelto):** la refactorización de precios dejó dos llamadas
al nombre viejo (`limpiarCentinela`, `getDescuentoViajante`) → `ReferenceError` en
`createPedido` y `agregarItemBonificado` (importación de pedidos en 500 entre 11:25 y
12:01). Hotfix `c3b0978`. Sin pérdida de datos: en esa ventana no entraron mails ni
se crearon pedidos. Causa de fondo: `ignoreBuildErrors: true` + el `tsc` completo del
repo se quedaba sin memoria (incluía `mobile/node_modules`) y abortaba sin reportar
errores. Ahora `tsconfig.json` excluye `mobile/` y `tsc` termina (~55 s con
`NODE_OPTIONS=--max-old-space-size=8192`). Línea base: **76 errores de tipo
preexistentes, ninguno de la fundación**. Para que no se repita quedó el chequeo
obligatorio **`npm run typecheck:movil`** (§14): alcance móvil en cero + base del
resto que solo puede bajar + un tsc que aborta nunca cuenta como verde.

### Validación en equipo (18/09/2026, NuStar 65-sp, Android 14)

Contra un Next local (`adb reverse`) con la base de **producción**. Todo dato creado
se marcó `TEST-FUNDACION` y se borró al terminar (verificado: 0 residuos).

| Criterio | Resultado |
|---|---|
| Instala y corre en el NuStar | ✅ |
| Modo avión + **reinicio del equipo**: abre con la sesión guardada, sin login | ✅ (tras el fix de abajo) |
| Modo avión: muestra datos de la réplica con frescura | ✅ "Datos al 18/9 10:34 (hace 19 min)" |
| Modo avión: acepta una escritura y la marca pendiente | ✅ contador 1, "Pendiente de enviar" |
| Al reconectar sincroniza solo, sin duplicar | ✅ 1 POST, 1 fila; reenvío de la misma clave ⇒ `duplicado`; misma clave con otro payload ⇒ `conflicto` |
| Atrás: hoja → detalle → listado → inicio → minimiza | ✅ (los filtros con `replace` no agregan pasos) |
| Borrado en el servidor se propaga a la réplica | ✅ (el viaje de prueba desapareció al volver a primer plano) |

**Bugs encontrados y corregidos durante la prueba:**
1. *Sesión perdida en arranque en frío* (app): el prefijo del almacén seguro se
   aplicaba sin `await`; el primer `get` buscaba `capacitor-storage_gm.sesion` y
   mostraba el login. Fix en `platform/almacen-seguro.ts` + reintentos de lectura en
   `Auth` (el Keystore del NuStar tarda >500 ms tras reiniciar). Tests de regresión en
   `test/auth.test.ts`.
2. *Chofer sin viajes* (ERP, **existente en producción**): `/api/chofer/me`,
   `/api/chofer/viaje/[id]` y `/api/vendedor/me` hacían `zonas(nombre)` desde
   `viajes`, ambiguo desde que existe `viaje_zonas` ("more than one relationship
   was found"); el error se ignoraba y el módulo chofer mostraba 0 viajes. Fix:
   `zonas!zona_id(...)` (misma forma de respuesta). **Afecta también a la web
   actual en `main`.**

**Nota de prueba**: no usar `adb shell am force-stop` para simular cierres: en este
equipo deja el renderer del WebView marcado "process is bad" hasta reiniciar.
Cerrar desde recientes o reiniciar el equipo.

---

## 16. Riesgos y decisiones abiertas

0. **Chequeo de tipos**: `next.config.mjs` sigue con `ignoreBuildErrors: true` (76
   errores preexistentes), mitigado con el chequeo obligatorio `npm run
   typecheck:movil` (§14). Activar la verificación de tipos en el build de Next
   queda para cuando la base llegue a cero.
   **Pendiente documentado (decisión del dueño: no tocar en la Sesión 0):**
   referencias rotas PREEXISTENTES, fuera de la fundación, que dan `ReferenceError`
   si alguien usa esa función/pantalla:
   - `app/api/articulos/[id]/packaging/route.ts` y `app/api/articulos/mappings/route.ts`
     → `createClient` no importado;
   - `app/ordenes-compra/page.tsx` → `supabase` no definido (2 usos);
   - `lib/actions/clientes.ts` → `updateClienteEmbedding` no definido;
   - `lib/pricing.ts` (motor legacy de pedidos manuales) → `calcularPrecioVentaOffline`,
     `calcularPrecioFinalOffline` no definidos.
   Están en la base de `typecheck:movil`; al arreglarlas, bajar la base.
1. **Introspección de la base bloqueada** en esta sesión (permiso del entorno): el
   esquema se infirió de `supabase/migrations/` y `scripts/`, que están incompletos
   (tablas centrales creadas fuera de migraciones). Ya confirmado en producción: las
   tablas con trigger tienen `id`, pg_cron activo, `viajes`/`pedidos` sin RLS
   efectiva para anon (ver 2).
2. **RLS (confirmado)**: con la anon key pública (la del bundle web) se leen filas de
   `viajes`, `pedidos` y `usuarios` sin sesión. Las apps no dependen de RLS (todo por
   API con Bearer), pero es un riesgo del ERP a resolver aparte.
3. **Keystore del chofer viejo perdido**: el APK viejo `com.gm.chofer` (si está en
   algún equipo) debe desinstalarse antes del nuevo. El NuStar de pruebas ya tiene el
   v0.1.1 firmado con el keystore de la fundación (`~/.gm-keystores/chofer.jks`): las
   versiones siguientes (v0.2.0…) actualizan encima sin desinstalar.
4. **Reloj del handheld**: mitigado con `Reloj` (desfasaje medido). Un equipo que
   nunca tuvo red desde que se cambió la hora usa el último desfasaje conocido.
5. **pg_cron**: activo y verificado (materializó un programado a la hora exacta).
6. `.env.vercel`: sacado del repo y en `.gitignore` (queda en el historial de git).

---

## 17. Depósito (com.gm.deposito) — Sesión 3

Réplica fiel de `app/deposito/` (sin funciones nuevas), offline-tolerante. Código:
`mobile/apps/deposito/src` (`datasets.ts`, `datos/` = búsqueda local + overlay + hooks,
`pantallas/`, `rutas.tsx`). Servidor: `lib/deposito/*`, `lib/mobile/{sync,outbox}/deposito.ts`.

### Datos
| Dataset | Modo | Refresco | Contenido |
|---|---|---|---|
| `deposito_pedidos` | delta (`pedidos`, `pedidos_detalle`) · invalidable | segundos (sondeo 15 s) + 45 s | pedidos `pendiente/en_preparacion/impreso` con renglones, artículo (EAN, bulto, `orden_deposito`), quién tomó cada renglón y lo necesario para recalcular bonificados |
| `deposito_recepciones` | snapshot | 60 s + al entrar | = GET web: OCs pendientes + última recepción |
| `deposito_devoluciones` | snapshot | 2 min + al entrar | = GET web |
| `deposito_articulos` | delta (`articulos`) · invalidable | segundos | catálogo activo: códigos, stock, orden, proveedor, categoría, fracción, marca |
| `deposito_catalogos` | snapshot | 30 min | proveedores, tipos de bulto/fracción, transportes |

Ninguno depende del usuario ⇒ `replicaPorUsuario: false`. Todo stock mostrado sale de la
réplica con su `<Frescura>` (ámbar a los 10 min); lo ajustado sin enviar lleva la marca
"⇪ sin enviar". `orden_deposito`: hoy la web **no** ordena el picking por él (la lista
sale en el orden del pedido) y la app lo respeta; sí lo usa, igual que la web, el
recorrido Anterior/Siguiente de Modificación de artículos (calculado sobre la réplica).

### Picking offline y política de concurrencia
- **Progreso persistente**: cada renglón marcado es una operación del outbox (durable
  al instante). La pantalla = réplica + operaciones sin enviar (overlay), así un picking
  a medias sobrevive a cerrar la app, cambiar de pantalla o perder WiFi, sin guardar nada
  aparte. Finalizar sin señal saca el pedido de la cola ("N finalizados sin enviar").
- **Bonificados**: se recalculan en el equipo con `lib/deposito/bonificados.ts`, la
  misma función que usa el servidor ⇒ offline se ven (y se confirman) las mismas unidades.
  **Desde el 03/11 (v0.4.2, pedido de Juan) NO quedan preparados solos**: se calcula la
  cantidad a entregar, pero el renglón bonificado queda PENDIENTE y se prepara AL FINAL
  (aparece recién con todos los artículos normales resueltos; escanearlo antes avisa y no
  abre). Se marca como cualquier artículo y sin eso `cerrarPicking` no cierra. Regla única
  `estadoBonificadoPicking` (`lib/deposito/bonificados.ts`), usada por
  `recalcularBonificadosPedido` y por el overlay: lo que marcó un operario no se pisa
  (tampoco al facturar); sin unidades para regalar se resuelve solo; pedidos cerrados antes
  de la regla quedan como estaban.
- **Política (la del backend web, ahora blindada)**: un pedido lo preparan VARIOS
  operarios a la vez; **un renglón es de quien lo marca primero**. Otro operario lo ve
  con 🔒 y el nombre, y no puede tocarlo; devolverlo a pendiente lo libera. No hay lock
  de pedido.
  - Servidor: el reclamo se inserta en `picking_items` ANTES de escribir la cantidad
    (índice único `ux_picking_items_renglon`); el que pierde la carrera recibe 409 y su
    cantidad **no** se escribe ⇒ nunca hay picking duplicado ni pisado.
  - Dos equipos sin señal sobre el mismo renglón: gana el primero que sincroniza; al
    otro la operación le vuelve **rechazada** ("Ya lo preparó Ana…"), visible en la
    pantalla del pedido con "Entendido", y la lista se re-sincroniza sola.
  - Valores ABSOLUTOS por renglón + clave de idempotencia ⇒ reenviar es inocuo.
    `picking.cerrar` es idempotente (dos operarios finalizando = un cierre); si al
    cerrar quedan renglones pendientes (otro los liberó) ⇒ rechazo y el pedido vuelve a la cola.
  - Renglón sobre pedido ya cerrado ⇒ rechazo ("El pedido ya se cerró").
- **Recepción**: todo se direcciona por la OC (la recepción se crea sola en el servidor:
  se puede empezar a contar sin señal). Conteo absoluto por artículo (último escritor
  gana), primer control de bultos registrado vale, finalizar idempotente con candado.
- **Recepción en bultos y unidades** (16/11, entrada E-30/E-40): `cantidad_oc` va en la unidad de la línea de
  la OC (`ordenes_compra_detalle.tipo_cantidad`, vacío = bulto) y `cantidad_fisica` en `unidad_conteo` (vacío = la de la
  OC; fuera de OC = unidad). El stock, el kardex y `movimientos_stock` suben SIEMPRE en unidades: al finalizar,
  `finalizarRecepcion` multiplica por `articulos.unidades_por_bulto` y suma con `recepcion_aplicar_stock`
  (migración 20261116a: una transacción, marca por línea ⇒ finalizar dos veces suma una). Regla única, pura y
  compartida con la app: `lib/deposito/unidades.ts` (`@gm/deposito`); la pantalla muestra "2 bultos × 24 u = 48 u".
  Las APK ≤ 0.5.1 no mandan `unidad`: cuentan en la unidad de la OC y el servidor convierte igual.
- **Stock**: el ajuste es un conteo del operario y se aplica siempre; si el stock cambió
  entre el conteo y el sync queda una alerta `stock_conteo` en `mobile_alertas_integridad`.
  `deposito_ajustes_movil` audita cada ajuste (incluye el motivo) y evita la doble suma.
- **Datos de artículo**: compare-and-set por campo; lo que otro cambió no se pisa y
  vuelve como rechazo explicando qué campo.
- **Volver un pedido ya preparado a la cola** (26/10, para el "volver a pendiente" del #17 de
  la prueba de salida): SIEMPRE con `reiniciarPicking` (`lib/deposito/picking.ts`), nunca
  cambiando solo `pedidos.estado`. Deja cada renglón PENDIENTE, en 0 y sin dueño en
  `picking_items`; si no, el pedido se ve "Listo" y los renglones quedan trabados a nombre
  de quien los preparó (índice único). La app no cambia: le llega como un pendiente más.
- **Cantidad que separaste arranca VACÍA** (29/10, P2-16): `PanelCantidad` con
  `exigirCantidad` no confirma nada (ni el botón ni el segundo escaneo) hasta que el
  operario escribe lo que contó; escribir 0 = faltante (`datos/cantidad.ts`). Nunca volver
  a precargar lo pedido: así se confirmaba sin contar. Recepción igual desde el 30/10 (v0.4.1):
  arranca vacía aunque el artículo esté en la OC; 0 = no llegó (el servidor lo deja faltante).
- **Teclado**: un solo detector, el de core (`useTecladoAbierto` = `useTecladoAbiertoCore`,
  `ui/teclado.ts`); `Marco` descuenta `--gm-teclado` (0px cuando el WebView ya se achicó).
- **Reiniciar / Soltar** (29/10, P2-18): botón "⋯ Opciones" en la cabecera del pedido.
  `picking.reiniciar` → `reiniciarPreparacion` (todo a 0 y sin dueño, la sesión sigue) y
  `picking.soltar` → `soltarPedido` (todo a 0, TODAS las sesiones terminadas, el pedido
  vuelve al estado de antes: `pedidos.estado_antes_preparacion`, que guarda
  `abrirPicking`; sin la migración 20261029_deposito_soltar_pedido.sql vuelve a
  "pendiente"). Puede el que tiene la sesión (o cualquiera si nadie la tiene); con
  renglones de OTRA persona, solo admin (409 `renglones_de_otro` / `sin_sesion`). Los
  dos idempotentes; el overlay deja todo pendiente al instante, sin señal.
- **Bultos al finalizar** (29/10, P2-19): siempre se abre "Finalizar la preparación":
  "Cargar bultos" (bultos y pallets viajan en `picking.cerrar` y `cerrarPicking` los graba
  en la MISMA escritura que el estado) o "Dejar para después del control" (no manda
  bultos: no se pisa lo que haya; la oficina los carga en el viaje, #22). Sin la columna
  `pallets` graba solo los bultos.

### Renglón del artículo y ficha (22/09/2026, pedido del dueño tras el primer uso)
**Problema:** la descripción iba en UNA línea a 22 px y se cortaba a los ~14 caracteres:
"PROTECTOR ANATÓMICO S/D ROSA x20u" se leía "PROTECTOR ANAT" y no se distinguía de
"…C/D VERDE x40u". Medido en el mock con datos del largo real (360×800):

| | antes | ahora |
|---|---|---|
| caracteres visibles | 13–15 (de 39–54) | 36–44 |
| alto del renglón | 105 px | 90 px |
| renglones en pantalla | 3 | 4 |

**Cómo:** descripción en DOS líneas a 17 px (`DESCRIPCION` en `ui.tsx`, line-clamp 2) y
alto ganado en el resto: `Encabezado` 56 → 44 px y `Frescura` más fina (props `compacto`
**opt-in** del core: chofer y vendedor quedan igual), cabecera del pedido/recepción en dos
renglones, barra de progreso más fina y la ayuda del swipe solo mientras el pedido no se
empezó. El catálogo real tiene mediana 33 caracteres y p90 45: entran casi todos; lo que
no entra se lee en la ficha.

**Ficha del artículo** (`pantallas/comunes/FichaArticulo.tsx`): un TOQUE en el renglón la
abre (picking y recepción) con foto, descripción completa, SKU, marca, unidades por bulto
y EAN. Es un overlay `?ficha=<articulo_id>`: el botón atrás la cierra sin salir de la
pantalla, y si el operario escanea con la ficha abierta, la pantalla de cantidad REEMPLAZA
la entrada (atrás vuelve a la lista, no a la ficha).
- El swipe para marcar faltante no cambia: en `TarjetaSwipe`, un dedo que se movió más de
  6 px (swipe o scroll) nunca cuenta como toque.
- Los datos salen de la réplica (`deposito_articulos`), así que la ficha abre sin señal.
  La FOTO es lo único que viaja por red: `articulos.imagen_url`, bucket **público**
  `articulos-imagenes` (no vence, no hay que firmarla), la tienen ~42 % de los artículos y
  suma ~133 KB a la réplica. Sin foto cargada, sin señal o si la URL no resuelve, la ficha
  dice el motivo en vez de mostrar una imagen rota. **Pendiente del mes de prueba:** un
  artículo que nunca se vio con WiFi no muestra la foto offline (el WebView solo cachea lo
  ya visto); si molesta, habría que guardar las fotos en la réplica.

### Artículo dado de baja: "¿Reactivarlo?" (regla del dueño, 20/10/2026)
La réplica `deposito_articulos` solo trae artículos **activos**. Cuando el operario escanea o
tipea un código (SKU con o sin ceros, EAN o código de bulto) que no tiene ningún activo, y
hay señal, la app pregunta al servidor — `GET /api/mobile/deposito/articulo-baja?codigo=`
(online-only, rol depósito, `buscarDadoDeBajaPorCodigo` de `lib/articulos/estado.ts`) — si es
de un artículo **dado de baja**. Si lo es: hoja `?ver=baja` "Este artículo está dado de baja:
<SKU> <descripción>. ¿Reactivarlo?" (atrás la cierra). Confirmar encola
**`articulo.reactivar` `{ articulo_id }`** (handler en `lib/mobile/outbox/deposito.ts`): llama a
`cambiarEstadoArticulos(admin, [id], true, <usuario de la sesión del equipo>, "app_deposito")`
(el RPC/trigger guardan quién y desde dónde), es idempotente (si ya está activo no cambia
nada) y devuelve el parche de réplica, así el artículo aparece enseguida; en Modificación de
artículos se abre solo en cuanto llega. Sin señal: el aviso de siempre "No se encontró el
código …" + "(sin señal no se puede ver si está dado de baja)".
- Dónde: escaneo en Modificación de artículos, Recepción (lista, buscar, faltantes) y
  Devoluciones; lo **tipeado** en el buscador de esas pantallas (si parece un código y ningún
  activo lo tiene exacto, consulta tras 600 ms y muestra un aviso con "¿Reactivarlo?").
  **No** en picking: ahí se busca un renglón del pedido, no un artículo del catálogo.
- Código: `pantallas/comunes/DadoDeBaja.tsx` (`useDadoDeBaja`, `AvisoBaja`), `pareceCodigo` /
  `hayActivoConCodigo` en `datos/busqueda.ts` (tests: `test/deposito-baja.test.ts`).

### Lector
`useLector` en toda pantalla donde hoy se identifica un artículo. En la lista del
pedido / recepción el gatillo abre la cantidad del renglón; **un segundo gatillo sobre
el mismo artículo confirma** la cantidad mostrada (sin tocar la pantalla); otro código
ahí da error y no pierde nada. Buscar y tocar es siempre posible (mercadería sin
etiqueta). `useCampoSinRafaga`: el lector-teclado tipea en el input con foco; al
detectarse la lectura se restaura el valor previo (bug real encontrado en el NuStar:
un segundo escaneo dejaba la cantidad en 0). Cantidades de 7+ cifras se rechazan.

### Navegación — matriz del botón atrás (verificada en navegador y con el botón físico del NuStar)
| Pantalla | Ruta | Atrás va a |
|---|---|---|
| Inicio | `/` (05/11: ordenado por uso — PREPARAR PEDIDOS grande arriba con la cola y los urgentes; Recibir y Devoluciones medianos; Modificar artículos y Cargar pedido chicos abajo; sin scroll) | minimiza (el proceso y el outbox siguen vivos) |
| Cambiar de usuario (hoja) | `/?ver=salir` | cierra la hoja |
| Cola de pedidos | `/preparar` (`?plegados=` replace) | Inicio |
| Pedido (lista) | `/preparar/:id` | Cola — **el progreso queda "en curso"** |
| Buscar artículo | `/preparar/:id/buscar` (`?q=` replace) | Pedido |
| Cantidad | `/preparar/:id/item/:detId` | Pedido (desde Buscar se entra con replace; "Volver al scanner" = replace a Buscar) |
| Faltantes | `/preparar/:id/faltantes` | Pedido |
| Finalizar con bonificados (hoja) | `?ver=finalizar` | cierra la hoja · confirmar ⇒ Cola |
| Aviso de pedido urgente | `?urgente=<id>` sobre la pantalla actual | cierra el aviso · "¡Preparar!" = replace al pedido |
| Órdenes a recibir | `/recibir` | Inicio |
| Recepción (control de bultos o lista) | `/recibir/:id` | Órdenes |
| Buscar / Cantidad / Faltantes | `/recibir/:id/{buscar,item/:articuloId,faltantes}` | Recepción (mismas reglas que picking) |
| Documentos (online-only) | `/recibir/:id/documentos` | Recepción |
| Devoluciones | `/devoluciones` | Inicio |
| Buscar artículo del camión | `/devoluciones/buscar` | Devoluciones |
| Devoluciones con ese artículo | `/devoluciones/articulo/:artId` | Devoluciones ("Buscar otro" = replace a Buscar) |
| Confirmar devolución | `/devoluciones/:id` | la pantalla desde la que se abrió |
| Modificación de artículos | `/articulos` (`?q= ?prov= ?cat=` replace) | Inicio |
| Filtro proveedor / categoría (hoja) | `?ver=prov` · `?ver=cat` | cierra la hoja |
| Listado navegable | `/articulos/lista?rec=…` | Modificación de artículos |
| Editor de artículo | `/articulos/:id?rec=…` (`?tab=` y Anterior/Siguiente = replace) | Listado (o búsqueda), con autoguardado de datos |
| Enviar a INEXISTENTE (hoja) | `?ver=inexistente` | cierra la hoja |
| Artículo dado de baja, ¿reactivar? (hoja) | `?ver=baja` (artículos, recepción, devoluciones) | cierra la hoja |
| Operaciones pendientes | `/pendientes` | la pantalla anterior |
| Cargar pedido (inicio) | `/cargar` (`?ver=descartar` · `?ver=reemplazar`) | Inicio — **el pedido a medio cargar queda guardado** |
| Elegir cliente | `/cargar/cliente` (`?q=` replace; `?cambiar=1` cambia el del pedido) | Cargar pedido (elegir = replace al pedido) |
| Pedido que se carga | `/cargar/pedido` (`?ver=cerrar`) | Cargar pedido, sin perder nada (borrador en el equipo) |
| Agregar artículo / Cantidad | `/cargar/pedido/buscar` · `/cargar/pedido/item/:artId` | Pedido (mismas reglas que picking) |
| Pedido finalizado / sin señal | `/cargar/listo` (replace del cierre) | Cargar pedido |

### Usuarios y turnos
El módulo trabaja con **un usuario por operario** (el picking registra quién preparó
cada renglón). Cambiar de usuario (ícono del inicio) es inmediato: sin borrar la
réplica y sin perder lo pendiente del anterior (sesión aparcada, §7). Medido: 54 ms
hasta el inicio del operario siguiente; lo pendiente del anterior salió a su nombre.

### Diferencias con la web (impuestas por navegación / offline / plataforma)
- Encabezado del core (atrás, "En línea/Sin red", contador ⇪) en lugar del header web.
- El aviso de urgente sale de la réplica (no hay Realtime ni keys en el APK).
- Fotos + OCR de recepción: botón único "📷 Documentos" → pantalla online-only.
- `confirm()` nativos ⇒ hojas con historial. "Cambiar a Chofer" no existe (es otro APK).
- La búsqueda es local (todas las palabras, sin acentos) en vez del motor trigram/vector.
- Inicio con contadores por módulo. Fecha de la OC sin corrimiento de huso.

### Incidente del preview (18/09/2026): cola vacía y fotos que no abren — causas PREEXISTENTES
Revisando el preview de la rama, el dueño vio la cola de `/deposito` vacía y no pudo abrir
las fotos de facturas. **Ninguna de las dos venía de la rama ni de la migración** (la web
no depende de `20260919_mobile_deposito.sql`); las dos están igual en producción:

1. **Cola vacía** — `GET /api/deposito/pedidos` (sin tocar por la rama) hacía
   `pedidos + pedidos_detalle embebido + ORDER BY + LIMIT`. Postgres arma los renglones de
   TODOS los pedidos de la cola antes de ordenar; con **1.285 pedidos / 53.867 renglones**
   (1.267 `impreso` acumulados desde abril) supera el statement timeout de 8 s — medido:
   hasta una página de 20 muere a los 8 s, sin `ORDER` tarda 0,5 s. La route devolvía 500
   y la pantalla, al no recibir un array, mostraba "0 pedidos" **sin ningún error**. Aunque
   terminara, la respuesta pesaba **21 MB** (Vercel corta en 4,5 MB).
   *Fix:* `lib/deposito/cola.ts` — pedidos sin embeber + conteos por tandas (1.286 pedidos
   en 0,51 MB); la pantalla ahora muestra el error si la API falla. Migración
   `20260919_idx_pedidos_detalle_pedido.sql` (índice por `pedido_id`: contar los renglones
   de 100 pedidos tardaba ~4 s) — opcional, acelera todo el ERP.
2. **Fotos** — viven en el bucket **privado** `comprobantes`; `url_imagen` guarda una URL
   firmada por 7 días (o una "public" que un bucket privado nunca sirve). Pasada la semana
   no abre ninguna desde depósito (la pantalla de OC del ERP sí, porque re-firma al leer).
   *Fix:* `firmarDocumentosRecepcion()` firma al servir (POST `/api/deposito/recepciones`,
   que usan la web y la app). Verificado: 9 de 12 abren; las 3 restantes son registros sin
   archivo (`mock-storage.com`, una subida fallida `error-upload/…`, un `null`, de mayo/junio).

**Regla que queda:** nunca embeber una tabla de renglones en un listado con `ORDER`/`LIMIT`;
y un listado que recibe un error lo muestra (un "vacío" silencioso tapó esto).

### Alcance de la cola en el handheld (DECIDIDO por el dueño, 18/09/2026)
La cola completa (21 MB) no se puede replicar. `DIAS_IMPRESO = 7` en
`lib/mobile/sync/deposito.ts`: se replican todos los `pendiente` y `en_preparacion`, los
`impreso` de los últimos **7 días** y cualquier pedido con picking empezado (medido: 97
pedidos, 3.832 renglones, 1,95 MB, 2,5 s). La web sigue mostrando la cola completa.
En delta, un `impreso` que envejece no genera evento: sale del equipo en el próximo snapshot.

### PENDIENTE (tarea aparte, DESPUÉS de cerrar esta app): depurar los `impreso` viejos
**No se tocó ningún pedido.** Propuesta para la limpieza pre-producción; se ejecuta solo con
OK del dueño, paso por paso.

*Foto del 18/09/2026 (solo lectura):* pedidos por estado — impreso 1.268 · eliminado 269 ·
en_preparacion 13 · facturado 6 · pendiente 5 · en_viaje 3 · en_venta 1. De los impresos,
**1.189 tienen más de 7 días**: ninguno con viaje asignado; 6 con comprobante de venta, 2 con
remito, 211 con movimientos en kardex, 1 con sesión de picking ⇒ **214 con alguna evidencia
de haberse despachado** y **975 sin ninguna** (abr 82 · may 219 · jun 167 · jul 196 · ago 189 ·
sep 122). Mientras sigan en `impreso`, la cola web crece sin techo (hoy carga en segundos
gracias a `lib/deposito/cola.ts`, pero son 1.286 filas que nadie va a preparar).

1. **Qué pedidos exactamente.** Solo `estado = 'impreso'` con `created_at` anterior a una
   fecha de corte que fija el dueño, y **sin** picking empezado (`picking_sesiones`
   EN_PROGRESO) ni renglones con `estado_item` distinto de PENDIENTE. Antes de tocar nada se
   exporta el listado (número, cliente, fecha, total, evidencia) para que el dueño lo revise
   y saque a mano los que sí haya que preparar. Se tratan como DOS grupos:
   - *A — con evidencia* (comprobante / remito / kardex): ya salieron del depósito.
   - *B — sin evidencia*: hay que decidir uno por uno o por período (¿se entregaron por fuera
     del sistema?, ¿son pruebas de la carga inicial?, ¿nunca se hicieron?).
2. **A qué estado pasarían.** A decidir con el dueño, porque define reportes y cuenta
   corriente: grupo A ⇒ el estado que el ERP ya usa para lo despachado (`facturado` si tiene
   comprobante; si no, el que corresponda al circuito real — hoy hay solo 6 `facturado`, así
   que ese circuito todavía no es la norma). Grupo B ⇒ **no** inventar un estado nuevo ni usar
   `eliminado` a ciegas (la purga nocturna `/api/cron/purge-deleted-orders` los borraría de
   verdad): o pasan al mismo estado que A si el dueño confirma que se entregaron, o quedan
   como están. Un UPDATE de `estado` no mueve stock ni kardex (verificar triggers de
   `pedidos` antes: `trg_mobile_cambios` solo loguea).
3. **Cómo se revierte.** Antes del UPDATE: tabla de respaldo
   `pedidos_depuracion_20260918 (pedido_id PK, estado_anterior, depurado_at, lote)` poblada
   con el mismo filtro dentro de la misma transacción. Revertir un lote =
   `UPDATE pedidos p SET estado = d.estado_anterior FROM pedidos_depuracion_… d WHERE p.id =
   d.pedido_id AND d.lote = X AND p.estado = <estado nuevo>` (la última condición evita pisar
   un pedido que alguien tocó después). Se hace por lotes chicos (un mes por vez), verificando
   después de cada uno: conteo por estado, la cola de depósito, saldos de cuenta corriente y
   comisiones sin cambios. La tabla de respaldo se conserva hasta el cierre de la limpieza.
4. **Prevención.** Decidir con el dueño qué paso del circuito saca un pedido de `impreso`
   (hoy solo el picking digital lo hace); con la app en uso, los pedidos se cierran solos.

### Puesta en marcha — HECHA (18/09/2026)
1. ✅ `apk-deposito` → `main` (merge `3862a9a`, autorizado por el dueño tras verificar el preview); deploy OK.
2. ✅ Migraciones aplicadas por el dueño en el SQL Editor, en este orden:
   `20260919_idx_pedidos_detalle_pedido.sql` (contar renglones de 100 pedidos: ~4.000 ms → 222 ms;
   la consulta vieja que daba timeout: 427 ms) y `20260919_mobile_deposito.sql` (log de cambios
   de `pedidos` activo; `deposito_ajustes_movil` creada).
3. ✅ Cola web verificada por el dueño en producción (antes del merge estaba VACÍA: el error
   silencioso estaba vivo).
4. ✅ NuStar con `deposito-v0.2.0` (instalado encima del esqueleto) y sesión de un usuario `deposito`.

### Checklist contra PRODUCCIÓN en el NuStar 65-sp (18/09/2026) — SUPERADO
Datos de prueba creados por el dueño desde el ERP y marcados `TEST-DEPOSITO`: cliente, pedido
001566 (3 renglones) y OC-000010 (1 renglón, HALEON). Foto de solo lectura antes y después
(`scripts/foto-deposito.cjs`: filas de 18 tablas, numeración, stock de los 3.271 artículos).

| Prueba | Resultado |
|---|---|
| Cola real en el equipo | ✅ 98 pedidos (alcance 7 días), 001566 incluido |
| Ruta: abrir con red → **modo avión real** → renglón por búsqueda manual, faltante por swipe, salir a la cola y volver → reconectar | ✅ a los 14 s las 2 operaciones aplicadas **1 vez**; `picking_items` a nombre del operario |
| Interrupción: matada desde recientes en modo avión | ✅ reabre sin login en 500 ms; "En progreso · ⇪ 2 sin enviar" |
| Concurrencia: NuStar sin red marca un renglón; otro usuario (web) marca el mismo; reconectar | ✅ gana la web; al NuStar le vuelve **rechazado** "Ya lo preparó FABIAN…" con "Entendido", contador rojo; servidor sin duplicar |
| Cierre del pedido | ✅ `pendiente_facturacion` una vez; sale de la cola del equipo (98 → 97) |
| Recepción empezada y terminada sin red (la recepción no existía en el servidor): bultos 1/1, conteo, finalizar | ✅ aplicada 1 vez: stock 100 → 101, 1 kardex, 1 movimiento, OC `recibida_completa` |
| **Reintento del cierre de recepción** (bug del stock duplicado) | ✅ 2 reintentos con la misma función del handler ⇒ `ya_finalizada`; stock 101, 1 kardex, 1 movimiento |
| Limpieza | ✅ borrado por id (3 picking_items, 2 sesiones, 5 kardex, 1 movimiento, recepción+item, OC+detalle, pedido+3 renglones, cliente, 9 de `mobile_idempotencia`) y stock 101 → 100 con compare-and-set. **Foto final: IDÉNTICA** en las 18 tablas, numeración (`001565` / `OC-000009`) y stock; 0 residuos por texto. Queda solo lo no reversible: entradas del log `mobile_cambios` (se purgan a los 30 días) y `updated_at` del artículo |

Aprendido en la prueba: crear un pedido desde el ERP escribe 3 filas "venta" en kardex pero
**no** descuenta `stock_actual`; crear una OC escribe una fila "compra" en estado pendiente
ligada por `orden_compra_id` (hay que contarlas al limpiar datos de prueba).

### v0.3.0 (20/10/2026): devoluciones por renglón, cupo, tope de reintentos y el "faltante" de recepción

**1. Recepción: la base rechazaba "faltante" (encontrado en los logs de Vercel).** La regla
`recepciones_items_estado_linea_check` (de `scripts/036`, julio) solo aceptaba `pendiente`,
`ok`, `diferencia_cantidad` y `no_pedido`; todo el código escribe `faltante`. Consecuencias:
- **Web**: "Marcar faltante" decía "Marcado como faltante" y **no se guardaba nada** (`patchItem`
  no miraba la respuesta). En toda la tabla había 0 líneas `faltante`; las recepciones de
  OC-000007 (29/07) y OC-000008 (04/08) quedaron abiertas con todo en pendiente (eran de prueba:
  canceladas el 21/10 con foto antes/después idéntica).
- **APK**: la operación del 18/09 falló 1.156 veces, cada 15 s, y trabó la fila (ver O10, §4.2).
- No lo agarró el checklist del 18/09: probó contar y finalizar, nunca marcar un faltante en recepción.
- Arreglo: migración **`20261020d_recepciones_estado_faltante.sql`** (aplicada 21/10; agrega `faltante`;
  superconjunto, idempotente) y la web ahora muestra el error si el servidor no guardó.
- Limpieza del NuStar (con OK del dueño): antes de aplicar la migración se sacaron de la cola
  las 3 operaciones trabadas (2 recepciones "faltante" del 18/09 y "Abrir pedido 001576" del
  22/09, que al destrabarse habría pasado ese pedido de `impreso` a `en_preparacion` un mes
  tarde). Método: red cortada, build `--devtools` con la misma firma (v0.2.4), borrado por
  clave en IndexedDB vía CDP (§13), red restaurada.

**2. Revisión de devoluciones por renglón** (contrato en `docs/CUENTAS-CORRIENTES-APPS.md`).
Sin pantalla nueva, a pedido del dueño: la tarjeta de cada artículo queda igual que antes
(Vendible / No vendible de un toque, el caso normal) y un **✏️ Editar** despliega dentro de la
misma tarjeta *Aceptar / Rechazar*, *Cantidad aceptada* (`inputMode="decimal"` + `parseMonto`)
y *Motivo*. Un renglón rechazado se ve tachado; uno parcial muestra "2 de 3". Pie: "N de M
aceptados"; si se rechaza todo, el botón pasa a **⛔ Rechazar devolución**. Se valida antes de
encolar con la misma regla que el servidor (no más de lo devuelto).
- Operación nueva **`devolucion.revisar { devolucion_id, renglones: [{ id, aceptar,
  cantidad_aceptada, es_vendible, motivo }] }`** → `revisarDevolucion` (la misma función que
  la web). `devolucion.recibir` sigue para las APKs anteriores.
- Si la devolución ya no está pendiente (409 `devolucion_no_pendiente`: la resolvió la oficina
  u otro equipo) se trata como **hecha** (sale de la lista), no como error del operario.
- Editar es un despliegue dentro de la tarjeta, no una pantalla: igual que los botones de
  vendible, no agrega entrada al historial.

**3. Mercadería por cupo.** El equipo calculaba los bonificados con el % único viejo; ahora,
igual que el servidor (`lib/pedidos/mercaderia-bonificada.ts`), si el pedido tiene cupos
(`bonif_merc_origen`) calcula cada cupo por separado (`calcularBonificadosPorCupo`) y si no,
la regla vieja. La réplica `deposito_pedidos` manda `bonif_merc_origen` / `bonif_merc_pct` y
pasa a **`version: 2`** (sin eso los equipos con cursor no recibirían las columnas, §4.1).

**4. Tope de reintentos (O10)** en `@gm/core`: ver §4.2.

**Pruebas:** typecheck, 338 tests (3 nuevos de O10, 1 de cupo, revisión en devoluciones) y la
pantalla contra el mock (parcial 2 de 3 + rechazado + validación de "más de lo devuelto":
1 operación aplicada 1 vez, stock +2 solo en lo aceptado vendible, devolución `confirmado`).

### PENDIENTES DEL MES DE PRUEBA (no bloquean el uso)
1. ~~**Gatillo del lector físico.**~~ ✅ **Resuelto 23/09/2026**: el dueño confirmó que el NuStar
   tiene lector físico y funciona dentro de la app Depósito. Si algún equipo de reemplazo usara
   broadcast en vez de keyboard wedge: `configurarBroadcast(accion, extra)` (§11).
2. **Pantalla de fotos de recepción con documentos reales**: sacar foto de remito/factura
   (cámara del equipo), OCR, abrir con el ojito (URL firmada al servir) y eliminar. La OC de
   prueba no tenía documentos; la firma de URLs se verificó en la web (9 de 12 fotos abren; las
   otras 3 no tienen archivo).
3. **Devoluciones con el flujo real de chofer** (ver abajo), ahora con la revisión por renglón
   de la v0.3.0 (parcial, rechazo, motivo).
3b. **Riesgo del equipo, no de la app**: cuando Android actualiza el WebView (pasó el 13/10),
   los procesos nuevos quedan en pantalla blanca hasta reiniciar el equipo (§13). Si el
   operario la ve, reiniciar el NuStar.
4. Gestos con el dedo (swipe, objetivos táctiles): los prueba el depósito; acá se hicieron por adb.
   Incluye el TOQUE que abre la ficha del artículo y que el swipe siga saliendo natural.
5. ~~Detalles vistos en el equipo~~ **Resueltos el 26/10 (v0.3.1)**:
   - En Buscar (pedido, recepción, devoluciones), con el teclado abierto la lista quedaba chica:
     ahora `useTecladoAbierto()` (`ui.tsx`) esconde el pie y los contadores mientras el teclado
     está abierto y vuelven al cerrarlo. Detecta el teclado porque el WebView se achica (evento
     `resize` / `visualViewport`) y además vuelve a medir al enfocar o soltar un campo. Medido
     con la ventana a la mitad: de 1,2 a 2,8 artículos a la vista.
   - En la cola, "⇪ N sin enviar" iba al lado del número y la fecha y se partía en dos líneas:
     ahora es una etiqueta `SinEnviar n={N}` en la fila de la barra de progreso (que se achica),
     siempre en una línea.
   - Resuelto el 22/09: la descripción del artículo se cortaba a los ~14 caracteres (ver arriba).
6. Tarea aparte ya anotada: depuración de los `impreso` viejos (arriba).

### Devoluciones: FUERA del checklist contra producción (decisión del dueño, 18/09/2026)
No hay devoluciones cargadas en el sistema (0 filas). El flujo de la app (listado, buscar por
artículo, confirmar vendible / no vendible, `devolucion.recibir` idempotente) quedó probado solo
contra el mock. Se valida en el **mes de prueba con el flujo real**: el chofer registra la
devolución y depósito la recibe. Verificar ahí: que aparece en el handheld, que al confirmar
el stock de lo vendible sube UNA vez y que la devolución queda `confirmado`.

### Resultados de las pruebas de esta sesión (18/09/2026)
| Prueba | Dónde | Resultado |
|---|---|---|
| Ruta: cola con red → sin red: gatillo, 2º gatillo confirma, búsqueda manual + parcial, faltante → **recarga** → progreso intacto → finalizar → reconectar | navegador + mock | ✅ 7 operaciones, cada una aplicada **1 vez**; pedido cerrado 1 vez; servidor = pantalla |
| Concurrencia: Juan (sin señal) y Ana (con señal) marcan el mismo renglón | 2 instancias + mock | ✅ gana Ana; a Juan le vuelve rechazado con motivo y "Entendido"; su otro renglón entra; 🔒 en ambas pantallas; sin duplicados |
| Bonificados offline (10 %) | navegador + mock | ✅ 4 u calculadas en el equipo = 4 u que fijó el servidor |
| Recepción iniciada y terminada sin señal (bultos, fuera de OC, artículo sin EAN por búsqueda manual, finalizar) | navegador + mock | ✅ 12 operaciones aplicadas 1 vez; OC cerrada 1 vez |
| Cambio de usuario con 2 pendientes | navegador + mock | ✅ 54 ms; lo de Juan se envió **como Juan** con Pedro logueado; sesión aparcada descartada |
| Aviso de urgente en otra pantalla | navegador + mock | ✅ 3 s; atrás lo cierra |
| Lista de 6.000 artículos | navegador | ✅ 15 filas en el DOM; abre en ~20 ms |
| Arranque en frío | **NuStar 65-sp** | ✅ 457–598 ms |
| Interrupción: picking sin red → **matar desde recientes** → abrir | **NuStar 65-sp** | ✅ abre sin login, progreso y contador ⇪ intactos |
| Atrás físico: teclado → Buscar → Pedido → Cola → Inicio → minimiza | **NuStar 65-sp** | ✅ proceso vivo al minimizar |
| Reconexión | **NuStar 65-sp** | ✅ todo aplicado 1 vez al volver a primer plano |
| Lector físico | — | 🟡 este equipo no tiene servicio de escaneo; ráfaga simulada con `adb input text` (tiempos irregulares). Validar el doble gatillo con un lector real |
| Backend real (handlers contra Supabase) | — | 🟡 tipado y build en verde; sin ejecutar: necesita el deploy en `main` y un usuario `deposito` |

### v0.5.4 (18/11/2026): recepción — faltantes a la vista, cantidad con un toque, bultos y documentos (Tanda 1-C de entrada)

Visto en el NuStar con la v0.5.3. Solo cambia la app; el contrato del outbox (`recepcion.iniciar`,
`recepcion.conformidad`, `recepcion.item`, `recepcion.cerrar`) y las rutas del servidor NO cambian.

- **Una línea con menos de lo pedido no es "completa"** (E-92). El servidor guarda `estado_linea = 'ok'`
  para cualquier cantidad mayor a cero, y la app la pintaba verde. Regla pura en
  `apps/deposito/src/datos/overlay.ts`: `unidadesFaltantes(l)` (pedido − contado, en unidades),
  `lineaIncompleta(l)`, `textoFalta(l)` ("1 bulto (36 u)" / "22 u"). La lista las separa en
  "Llegó menos de lo pedido" (ámbar: "1 de 2 bultos · faltan 36 u") y "Recibidos completos".
- **Finalizar con faltantes pide confirmación** (E-93): `resumenCierre(r)` arma qué llegó y qué falta
  de cada artículo; la hoja (`useOverlay("finalizar")`) dice que la orden queda abierta para recibir el
  resto. Sin faltantes finaliza directo, como antes. La hoja es una entrada de historial: al confirmar
  se vuelve `pasos + 1`.
- **Tocar un renglón abre la cantidad** (`/recibir/:id/item/:articuloId`). La ficha del artículo quedó
  en el botón ⓘ del renglón (`onFicha` de `Linea`; el botón frena la propagación para no abrir la cantidad).
- **Control de bultos** (`ControlBultos`): lo escrito se guarda en el equipo en cada tecla
  (`datos/borradorBultos.ts`, `localStorage` por orden) y se borra al registrar; "Bultos OK" queda
  deshabilitado hasta tener los dos números (`faltaParaRegistrarBultos`, que también exige la
  observación si no coinciden); "Saltear" abre una confirmación (`useOverlay("saltear-bultos")`).
- **Documentos** (sigue siendo ONLINE-ONLY, misma ruta `POST /api/recepciones/[id]/ocr`):
  la foto se achica antes de subir (`comprimirFoto` de `@gm/cheques/foto`, 2000 px, JPEG 0,78);
  botón "PDF o archivo" (PDF hasta 4 MB: Vercel corta en 4,5); después de subir se muestra lo que
  leyó el sistema (tipo, número, total, renglones) o por qué no se pudo leer, en castellano
  (`datos/documentos.ts`: `lecturaDeDocumento`, `motivoNoLeido`, `revisarArchivo`).
- **Barra de datos** (`Frescura`, en `@gm/core`: las tres apps): con la sesión vencida dice
  "Sesión vencida: volvé a ingresar" en vez de "último intento falló" (`ui/aviso-sync.ts`).
  Vendedor y chofer lo reciben en su próxima APK.
- Pruebas: `packages/core/test/entrada-recepcion-app.test.ts`.

### v0.5.5 (18/11/2026): documentos de la recepción — varias hojas, cola sin señal y lectura aparte (E-38)

**Necesita en el servidor** la migración `20261118d_recepciones_documentos_hojas.sql` y el código de la
rama `entrada-t1c-deposito`. Sin la migración el envío se RECHAZA con un mensaje claro (cambió en la v0.5.6, ver abajo). La v0.5.3 / v0.5.4 siguen usando `POST /api/recepciones/[id]/ocr`, que no cambió.

- **Un documento = una o varias hojas.** En `/recibir/:id/documentos` el operario elige el tipo, saca
  todas las hojas ("📷 Otra hoja") y toca "Subir". Cada foto se achica al sacarla (`comprimirFoto`,
  2000 px / 0,78; si una sola pasa el tope, 1500 px / 0,6). Un PDF va solo (una hoja).
- **Outbox nuevo `recepcion.documento`** (`lib/mobile/outbox/deposito.ts`): payload
  `{ orden_compra_id, documento_local_id, tipo_documento, parte, partes, hojas: [{ nombre, mime, base64 }] }`.
  El handler **solo guarda**: sube las hojas al bucket `comprobantes`
  (`<recepción>/<documento_local_id>/p<parte>-<orden>.<ext>`, con `upsert`) y deja UNA fila en
  `recepciones_documentos` con `lectura_estado = 'pendiente'` (RPC `recepcion_documento_guardar_hojas`).
  No llama a la lectura automática: leer tarda hasta un minuto y trabaría la fila (O3), y un reintento
  la repetiría. Idempotente por `documento_local_id` (único). Se acepta con la entrega ya finalizada
  (la factura suele fotografiarse después de contar): usa `obtenerOCrearRecepcion` sin `abrirSiguiente`.
- **Tope por envío**: 3.000.000 de caracteres de base64 (`LIMITE_BASE64_ENVIO`; el servidor tolera
  3.700.000). Si las hojas no entran, `repartirEnEnvios` las parte en varios envíos del MISMO
  documento (`parte` 0..`partes`−1) y la app lo dice. El documento se lee recién cuando llegaron todas
  las partes (`documentoCompleto`).
- **Lectura aparte, con señal**: `POST /api/recepciones/[id]/ocr/leer { document_id }` lee TODAS las
  hojas en una sola llamada a Gemini (`processWithGemini` acepta un arreglo) ⇒ un solo comprobante.
  La dispara la pantalla sola cuando ve un documento "pendiente" (una vez por documento y por
  apertura de pantalla) y hay un botón "Leer ahora". **Idempotente**: la compuerta es la RPC
  `recepcion_documento_tomar_lectura` (una lectura a la vez; ninguna si ya tiene comprobante; una
  lectura colgada se puede retomar a los 3 minutos). Tipo "foto" = respaldo: no se lee.
- **Lo que ve el operario** (`lecturaDeDocumento`): "El sistema leyó" (tipo, número, total, renglones),
  "Subido. Falta leerlo", "Todavía están llegando hojas", "No se pudo leer" (con el motivo en
  castellano y "Probar leerlo de nuevo") o "Ya estaba cargado" (factura repetida).
- **Cola a la vista**: `documentosEnCola(ops, orden)` agrupa las partes por documento; se puede quitar
  de la cola lo que todavía no salió (`outbox.retirar`).
- La pantalla ya no exige señal ni que la recepción exista en el servidor para entrar.
- Reglas puras: `apps/deposito/src/datos/documentos.ts` y `lib/deposito/documentos-reglas.ts`
  (validación del envío, orden de las hojas). Servidor: `lib/deposito/documentos-recepcion.ts`.

### v0.5.6 (18/11/2026): arreglos de la revisión de documentos

**Orden de despliegue: primero el servidor (rama + migración `20261118d`), después la APK.**
La v0.5.5 no se instaló en ningún equipo; esta la reemplaza.

- **Lectura todo o nada** (`leerDocumentoRecepcion`): el documento queda "leido" recién cuando el
  comprobante tiene todos sus renglones. Si la lectura se corta antes, lo que quedó a medias se
  deshace (`revertirComprobanteOCR`) y se lee de nuevo. La compuerta deja retomar un documento
  "leyendo" de hace más de 6 minutos (la ruta tiene `maxDuration = 300`). No se deshace solo si el
  comprobante lo comparte otro documento o ya está validado: queda "no leído" y avisa a la oficina.
- **Documento muy pesado**: el lector acepta ~20 MB por pedido. Si las hojas pasan de 12 MB
  (`TOPE_BYTES_POR_LECTURA`) se leen en tandas (`tandasDeLectura`) y se unen (`unirLecturas`:
  renglones de todas, cabecera de la primera, totales de la última). Una tanda que falla = no leído.
- **Motivo en castellano**: el servidor manda `motivo` (para el operario, `motivoParaOperario`) y
  `detalle_tecnico` (el error crudo). En `datos_ocr` quedan `motivo_operario` y `motivo` (técnico,
  que es lo que usa la verificación de la oficina). La app muestra `motivo_operario`.
- **Permiso** `documentos_recepcion` (admin, administrativo, deposito) en `/ocr` y `/ocr/leer`.
- **Sin la migración**: el handler lo revisa ANTES de subir al bucket y RECHAZA con "Falta
  actualizar el sistema…: avisá a la oficina" (antes reintentaba subiendo todas las hojas cada vez).
- **Sin hojas huérfanas**: si la base rechaza el envío, lo subido en ese intento se borra del bucket.
- **Partes juntas**: todas las partes de un `documento_local_id` van a la recepción de la primera,
  aunque después se haya abierto otra tanda de la orden (`recepcionDeDocumento`).
- **App vieja**: un documento pendiente de leer se le sirve como "no leído" con el motivo
  "Pendiente de lectura" (`documentoParaApp`), no como leído ni como foto de respaldo.
- **Sin direcciones firmadas guardadas**: en `url_imagen` / `foto_url` se guarda la ruta
  (`/comprobantes/<ruta>`) y se firma al mostrar, como ya hacía el resto del sistema.
- La app espera la lectura hasta 310 s y muestra "pendiente" si la lectura quedó a medias.

### v0.5.7 (18/11/2026): varias fotos desde archivo en un mismo documento

Solo la app; no cambia el servidor ni el outbox.

- El `<input type="file">` de "PDF o archivo" lleva `multiple`: Capacitor lo traduce a
  `EXTRA_ALLOW_MULTIPLE` y el selector de Android deja marcar varias fotos (las 2 o 3 de una
  factura que llegó por WhatsApp). Entran como hojas del MISMO documento, en el orden elegido.
- Con hojas ya cargadas hay dos botones: "📷 Otra hoja" (cámara) y "🖼️ Otra hoja desde archivo".
  Se pueden mezclar fotos de la cámara y del archivo en un documento.
- Regla pura `revisarSeleccion(archivos, hojasActuales)` (`datos/documentos.ts`): un PDF va solo
  (ni con fotos ni con otro PDF), tope de 30 hojas, lo que no es foto ni PDF queda afuera con aviso.

---

## 18. Vendedor (com.gm.vendedor) — Sesión 1

Réplica fiel de `app/vendedor/` (sin funciones nuevas), offline-first. Código:
`mobile/apps/vendedor/src` (`datasets.ts`, `datos/` = búsqueda local · motor de precios ·
borrador · overlay · hooks, `pantallas/`, `rutas.tsx`). Servidor: `lib/vendedor/*`,
`lib/mobile/{sync,outbox}/vendedor.ts`, `lib/mobile/contexto-captura.ts`.

### Datos
| Dataset | Modo | Refresco | Contenido |
|---|---|---|---|
| `precios_*` (5, de la fundación) | delta · invalidable | **segundos** (sondeo 15 s) + al abrir + 5–10 min | insumos del motor: nunca un precio calculado |
| `vendedor_articulos` | delta (`articulos`) · invalidable | segundos | catálogo vendible con la forma de la web + `proveedor_id`, `created_at`, `codigo_bulto`, `sigla` (lo que el servidor usaba para resolver vistas y códigos) |
| `vendedor_catalogos` | snapshot | 30 min | 7 filas = los GET de la web: taxonomía, proveedores, ventas 180 d, listas permitidas, catálogos de ficha, cuentas bancarias, zonas |
| `vendedor_clientes` | snapshot (por lote) | 3 min + al entrar | cartera: fila del listado + campos de la ficha + bonificaciones + saldos real/proyectado |
| `vendedor_cc` | snapshot + **parcial** | 15 min · al abrir la ficha con señal se re-lee SOLO ese cliente | = GET `cliente/[id]` + comprados (devoluciones) + habituales |
| `vendedor_pedidos` | delta (`pedidos`, `pedidos_detalle`) · invalidable | segundos | 90 días + todos los vivos (tope 250), cada uno = GET `pedidos/[id]` |
| `vendedor_billetera` | snapshot | 10 min + tras cada cobro/pedido aplicado | billetera, comisiones ×2, detalle de comisión de los 150 pedidos más recientes, pagos por rendir, rendiciones, estadísticas |
| `vendedor_viajes` | snapshot + parcial | 10 min | listado + detalle de los viajes en curso y los 5 últimos |
| `vendedor_me` | snapshot | 5 min | = GET `me` |

Dependen del vendedor ⇒ `replicaPorUsuario` default (otro usuario en el equipo limpia la réplica).
Medido con la cartera más grande (86 clientes) y el catálogo real (1.841 artículos vendibles,
2.015 con insumos de precio): el fixture completo pesa 3,1 MB.

### Pedido sin señal
- **Borrador durable.** En la web el carrito ES un pedido `en_venta` guardado ítem a ítem en la
  base; sin señal eso no existe. Acá es un borrador por cliente en IndexedDB
  (`datos/borradores.ts`), persistido en cada cambio: matar la app a mitad de un pedido no
  pierde nada ("Pedido a medio cargar" en el inicio y en Mis pedidos). Guarda artículos y
  cantidades, **nunca precios**.
- **Una operación.** Confirmar = `pedido.crear` (o `pedido.editar`) con el estado FINAL de los
  renglones, condiciones, observaciones y `precios_al`. El borrador se suelta recién después de
  que la operación quedó durable en el outbox.
- **Pendiente de enviar.** Se ve en Mis pedidos (sin número: lo da la oficina) con su detalle
  completo. **Editable y descartable hasta que sincroniza** (`outbox.retirar`): editar lo devuelve
  al borrador con el MISMO `local_id`; al reconfirmar viaja una operación nueva. Si el envío
  anterior había llegado y se perdió la respuesta, el servidor lo encuentra por
  `pedidos.movil_local_id` y lo lleva al estado final en vez de duplicar.
- **Servidor** (`aplicarPedido`): valida cliente (activo, asignado), pedido editable
  (`esPedidoEditable` ⇒ si pasó a facturación, rechazo con `motivoBloqueo`), reconstruye insumos,
  verifica precios, y ejecuta las MISMAS server actions que la web (`createPedido` /
  `aplicarCondicionesPedidoVendedor` + reconciliar renglones con `agregarItemPedido` /
  `actualizarCantidadItem` / `eliminarItemPedido` + `confirmarPedidoVendedor`). `createPedido` no es
  transaccional: si se corta a mitad, el reintento entra por `movil_local_id` y completa lo que falte.
- **Editar un pedido ya confirmado**: los renglones que ya tenía conservan SU precio mientras no
  cambien las condiciones (la web tampoco los re-precia) ⇒ viajan con `precio_fijo` y no se
  re-verifican; los nuevos y los de un `en_venta` salen del motor. Desde el detalle del pedido
  las cantidades se guardan solas (una `pedido.editar` con `confirmar:false`; la pendiente
  anterior del mismo pedido se reemplaza).
- **"Guardar en la ficha"** desde el panel 👤: encola `cliente.editar` + `cliente.bonificaciones`
  Y deja esos valores como condiciones del pedido en curso. Motivo: sin señal la ficha cambia
  recién al sincronizar, y el servidor reconstruye la ficha a `precios_al` (anterior): si no
  viajaran en el pedido, el pedido saldría con las condiciones viejas.
- **Lista y facturación: ficha vs. pedido** (Juan, 03/11/2026, v0.4.11). Desde la FICHA rige
  para este y los próximos pedidos; desde **Confirmar pedido** ("✏️ Cambiar solo en este
  pedido", `ListaMetodoPedido.tsx`) solo para ese pedido, general o POR SEGMENTO
  (`CondPedido.segs` → columnas `lista_*_pedido_id` / `metodo_*_pedido`; viajan solo si se
  tocaron, así al editar no se pisan las que puso el ERP). Sin segmentar, el cuadro muestra una
  sola línea ("Neco · Presupuesto"). Cliente sin lista cuyo viajante impone una: al editar la
  ficha arranca con esa lista y el PATCH la acepta sin permiso de listas (y la completa sola).
  v0.4.12: la misma hoja se abre también desde el panel 👤 ("✏️ Lista y facturación solo este
  pedido"); el panel ya no tiene selectores generales ni guarda lista/método en la ficha.
- **Fracción = cantidad mínima** (Juan, 03/11/2026): `cantidad_fraccion > 1` es el mínimo de la
  línea. `agregar`/`setCantidad` del contexto completan hasta el mínimo (anotar 6 de fracción 12
  carga 12; el "−" del carrito no baja de ahí). La fila muestra "mín. 12 u". Sin fracción, libre.
- **Descuentos del cliente en el catálogo** (`piezas.tsx → PreciosConDescuento`): precio de lista
  en gris (sin general/viajante) y debajo los chips "−10% viajante", "−10% mercadería" con lo que
  le queda (mercadería = cupo aparte, se muestra como % del precio). Lista Especial: sin chips.

### Precios: vigencia = lo que el vendedor tenía a la vista (decisión de esta sesión)
`precios_al` = frescura (hora del SERVIDOR) más vieja de los 5 datasets `precios_*` al confirmar.
El servidor recalcula con los insumos vigentes a `min(capturado_at, precios_al)`.
- **Por qué**: con "vigentes a `capturado_at`" a secas, un cambio de precio hecho en el ERP con
  el equipo sin señal produce SIEMPRE diferencia (el equipo no puede conocerlo), se factura a un
  precio que el cliente no vio y la "alerta de integridad" pasa a ser ruido diario. Con
  `precios_al` el recálculo da idéntico por construcción; una diferencia vuelve a ser bug o dato
  corrupto ⇒ alerta al admin y se factura el precio del servidor, sin avisarle al vendedor.
- **Regla CONFIRMADA por el dueño (21/09/2026), con tope de 24 hs.** Un equipo unas horas sin
  señal vende con la lista de esa mañana, como la lista impresa que usaban (a la vista:
  `<Frescura>` "Precios al dd/mm hh:mm", ámbar pasados 30 min). Pero si al tomar el pedido hacía
  **más de 24 hs** que el equipo no actualizaba precios (`capturado_at − precios_al > 24 h`):
  - el servidor NO honra el precio del equipo: usa los insumos vigentes **al ingresar el pedido**
    (`vigenciaDelPedido()` → `garantizada: false`), no corre `verificarPreciosCapturados` (una
    diferencia es esperable, no una alerta) y devuelve `precios_garantizados: false`;
  - la app muestra, mientras dure, el cartel rojo fijo **"HACE MAS DE 24HS NO SE ACTUALIZAN
    DATOS, LA EMPRESA NO SE RESPONSABILIZA POR DIFERENCIA DE PRECIOS"** en el inicio, todo el
    catálogo, el carrito (que además aclara que el total es orientativo) y Precios
    (`usePreciosVencidos`, se re-evalúa cada minuto y desaparece apenas entra un sync).
  - Cuenta la antigüedad **al capturar**, no lo que tardó en sincronizar: un pedido tomado con
    precios frescos que sale 3 días después se respeta.
  - Una sola definición para servidor y app: `lib/vendedor/vigencia-precios.ts` (`@gm/vendedor`).
- **Cómo se inyecta sin tocar el camino web**: los 6 helpers de lectura de insumos de
  `lib/actions/pedidos.ts` consultan `capturaActual()` (AsyncLocalStorage). Un parámetro en una
  server action lo podría fijar un cliente remoto; un contexto en memoria del proceso, no.
- Cambios **programados**: el equipo los aplica solo a la hora exacta aun sin red
  (`useInsumosBase` re-renderiza en `proximaVigencia`).
- Medido: motor sobre los 2.015 artículos reales = 50 ms (0,025 ms por artículo).

### Búsqueda
Local sobre la réplica (`datos/busqueda.ts`), mismo orden que `hybridSearchIds`: código (exacto
sku/EAN/bulto → prefijo de sku) → texto (todas las palabras, sin acentos, también pegadas, con
el puntaje de `search_articulos`) → tolerancia a errores de tipeo por trigramas si lo exacto trae
menos de 4. **No está** la pata vectorial (embeddings, necesita red) ni los alias de proveedor.
**Prioridad por filtro activo** = la de la web: dentro de un filtro / proveedor / categoría se
busca SOLO en ese listado (`filtrarLocal`), y "Buscar en todo el catálogo" es explícito.
El texto de búsqueda vive en estado local y se guarda en la URL con 250 ms de retardo
(`useBusqueda`): escribir cada tecla en la URL re-renderizaba todo el árbol de rutas.

### Navegación — matriz del botón atrás
Verificada en navegador (`history.back()`) y con el **botón físico del NuStar** (flujo de pedido).
Replace = no agrega historial (atrás sale de la pantalla).

| Pantalla | Ruta | Atrás va a |
|---|---|---|
| Inicio | `/` | **minimiza** (proceso y outbox vivos). No existe ruta del ERP |
| Cerrar sesión (hoja) | `/?ver=salir` | cierra la hoja |
| Billetera | `/billetera` (`?tab=` `?comTipo=` replace) | pantalla anterior |
| Detalle de comisión | `/billetera/comisiones/:pedidoId?tipo=` | **Billetera en la pestaña comisiones** (abierto sin historial: `/billetera?tab=comisiones`) |
| Rendiciones | `/rendiciones` (`?abierta=` replace) · `?ver=confirmar` | Billetera · cierra la hoja |
| Mis pedidos | `/pedidos` (`?estado=` replace) | pantalla anterior |
| Pedido | `/pedidos/:id` (`local:<id>` = pendiente de enviar) | Mis pedidos (o la pantalla desde la que se abrió) |
| …quitar renglón / eliminar / descartar / foto | `?ver=quitar:<id>` · `?ver=eliminar` · `?ver=descartar` · `?foto=` | cierra la hoja · confirmar eliminar/descartar ⇒ Mis pedidos |
| Elegir cliente | `/pedido/nuevo` (`?q=` replace) | pantalla anterior. Elegir = **replace** (como la web): atrás desde el catálogo NO vuelve al selector |
| Catálogo | `/pedido/nuevo/:clienteId` (`?q=` replace) | pantalla anterior — **el pedido en curso queda guardado** |
| Proveedores | `…/proveedores` | Catálogo |
| Árbol de un proveedor | `…/proveedor/:provId` (`?q=` replace) | Proveedores |
| Novedades / Ofertas / Habituales | `…/filtro/:tipo` (`?q=` replace) | Catálogo |
| Rubro (tarjetas) | `…/rubro/:rubroId` | Catálogo |
| Categoría (lista) | `…/rubro/:rubroId/:catId` (`?q=` `?sub=` replace) | Rubro |
| Ficha del artículo | `?ver=articulo:<id>` sobre cualquier nivel | cierra la ficha (mismo nivel del catálogo) |
| Foto grande | `?foto=<url>` | la ficha / el listado |
| Panel del cliente (condiciones) | `?ver=cliente` | cierra el panel · "Ficha" y "Cuenta corriente" = replace |
| Buscar con la cámara | `?ver=buscar-foto` | cierra · elegir = replace a la ficha del artículo |
| Carrito | `…/carrito` | el nivel del catálogo donde estaba |
| Descartar pedido (hoja) | `…/carrito?ver=descartar` | cierra · confirmar ⇒ 2 atrás (el catálogo) |
| Pedido confirmado | `…/listo` (**replace** del carrito) | el catálogo, vacío (= "nuevo pedido para X"): nunca a un carrito ya enviado |
| Clientes | `/clientes` (`?q=` `?filtro=` `?localidad=` replace) | pantalla anterior |
| Cliente nuevo | `/clientes/nuevo` · `?ver=localidad` · `?ver=duplicado` | Clientes · cierra la hoja · guardar = replace a la ficha / al pedido |
| Ficha | `/clientes/:id` · `?ver=editar` · `?ver=bonif` · `?hoja=localidad` · `?conf=reasignar\|eliminar` | pantalla anterior · cada hoja se cierra sola |
| Cobrar | `/clientes/:id/cobrar` (`?tab=` `?abierto=` `?metodo=` replace) · `?ver=falta` | Ficha · cierra el diálogo · registrar = replace a la ficha |
| Devolución | `/clientes/:id/devolucion` (`?q=` replace; `?ok=1` replace) | Ficha |
| Devolución · catálogo | `/clientes/:id/devolucion/catalogo` | Devolución (la lista en curso sobrevive: sessionStorage) |
| Pago | `/pago` (`?q=` `?deuda=` replace) | Inicio |
| Estadísticas | `/estadisticas` | Inicio |
| Viajes · nuevo · detalle | `/viajes` · `/viajes/nuevo` (crear = replace al detalle) · `/viajes/:id` · `?ver=completar` | Inicio · Viajes · Viajes · cierra la hoja |
| Precios | `/precios` (`?q=` `?orden=` `?c=` replace) · `?ver=agregar` · `?foto=` | Inicio · cierra la hoja |
| Operaciones pendientes | `/pendientes` (core) | la pantalla anterior |

### Políticas de conflicto (complementa §6)
- `pedido.crear` / `pedido.editar`: arriba. Cliente dado de baja o reasignado ⇒ rechazo con motivo.
- `pedido.eliminar`: ya eliminado ⇒ éxito; con comprobante vivo o fuera de estado editable ⇒ rechazo.
- `cliente.crear`: el `id` lo genera el equipo ⇒ reenviar no duplica, y un pedido tomado al
  cliente nuevo (FIFO: va después) ya lo referencia. CUIT existente ⇒ rechazo indicando cuál.
  El equipo reproduce la regla de lista del servidor (la del viajante si la impone) para que el
  precio offline coincida.
- `cliente.editar`: CAS por campo; lo aplicable se aplica y lo pisado por otro vuelve como rechazo
  listando los campos.
- **Cobro rechazado ≠ error transitorio** (corregido en esta rama). Las RPC `cobranza_crear` /
  `cobranza_anular` rechazan por regla de negocio con `RAISE EXCEPTION` ⇒ SQLSTATE **P0001**
  (comprobante anulado, no es del cliente, lo imputado supera el pago…). Antes la route lo devolvía
  como **500**: la app lo reintentaba para siempre y, por FIFO, TRABABA todo lo cargado después.
  Ahora `lib/cobranzas/errores.ts` lo clasifica (`ErrorReglaCobranza`) y
  `/api/viajante/cobro` (POST y DELETE) responde **422** `{ error, mensaje, codigo:
  "regla_negocio", reintentable:false }`; cualquier otro error sigue siendo 500 = transitorio.
  Retrocompatible: `error` lleva el mismo texto y la web ya trataba todo `!res.ok` igual; los
  otros llamadores de `crearCobranza` / `anularCobranza` reciben el mismo `message`. En la app el
  cobro queda **rechazado** (sale de la cola, lo de atrás se envía), deja de reservar el
  comprobante, y el motivo se ve en el **inicio**, en la ficha y en Cobrar hasta tocar "Entendido".
  Limitación preexistente de la web: un cobro a VARIOS clientes no es transaccional entre clientes
  (la app siempre cobra de a uno).
- `cobro.registrar`: payload = body de la web; la clave de idempotencia del outbox es la que la
  route ya usaba (`cobranza_crear` deduplica). Lo cobrado sin señal RESERVA los comprobantes en el
  equipo (overlay = `en_cobro` del servidor): no se puede cobrar dos veces lo mismo.
- `cobro.anular`: ya anulado ⇒ éxito. `devolucion.registrar` / `viaje.crear`: id del equipo.
  `viaje.cliente_no_va`: valor absoluto. `viaje.estado`: transición idempotente.

### Diferencias con la web (impuestas por navegación / offline / plataforma)
- Encabezado del core (atrás · En línea/Sin red · ⇪) + `<Frescura>`; los subtítulos van en una
  franja debajo. `alert()`/`confirm()` ⇒ toast y hojas con historial.
- El carrito guarda en el equipo y envía al confirmar (la web autoguardaba ítem a ítem); por eso
  existe "Descartar este pedido" y el aviso "Pedido a medio cargar".
- Logout: `runtime.salir()` (no deja salir con operaciones sin enviar).
- Alta de zona/localidad, rendir, OCR de comprobantes, BCRA, PDF de comprobantes/remitos e
  identificar un producto por foto: **online-only**, deshabilitados sin red con el motivo a la
  vista. La foto del **código de barras** sí funciona sin señal (se lee en el equipo).
- Un viaje creado sin señal muestra sus clientes recién cuando se envía (la zona de cada cliente
  la resuelve el servidor).
- Los tres mapas de estados de pedido de la web (distintos entre sí) quedaron en uno (`ui.tsx`).
- Conocido: si se reasigna el vendedor de un cliente sin señal, la lista que impone el nuevo
  viajante se ve recién al sincronizar.

### Colores: sistema Megasur (23/09/2026)

Pedido del dueño: aplicar la paleta del PDF "Megasur · Sistema de color v1" **solo en colores**
(sin tocar medidas, pantallas ni funciones). Implementación:

- `apps/vendedor/src/tema.css` es la hoja de la app (la importa `main.tsx` en lugar de
  `@gm/core/styles.css`, que sigue incluida adentro). Con `@theme` **redefine las familias de
  Tailwind que ya usaba el código**, así no hubo que reescribir clases: emerald (la "marca")
  → Azul Megasur · gray/slate → neutros tintados de azul · green → éxito · red → error ·
  amber/orange/yellow → alerta · blue/sky → cian · violet/purple/indigo → lavanda.
- Además define las familias con nombre propio (`azul`, `cian`, `lavanda`, `ambar`, `neutro`,
  `exito`, `alerta`, `error`) para lo que la paleta asigna explícitamente: **Ámbar Oferta solo
  en ofertas** (badge −x %, banner Ofertas), **"sin enviar" en lavanda**, chips de estado de
  pedido con fondo tono 50 + texto 700/800 + punto (`ESTADO_BADGE` en `ui.tsx`).
- Cáscara compartida: el core ahora usa tokens (`bg-barra`, `bg-en-linea`, `bg-sin-red`,
  `bg-en-cola` y sus `-texto`) definidos en `packages/core/src/ui/styles.css` con **los mismos
  valores de siempre** ⇒ Depósito y Chofer no cambian; Vendedor los redefine (barra Azul
  Megasur, "En línea" cian, "Sin red" alerta, cola lavanda, textos Azul Noche).
- Tintes del catálogo (`catalogo-ui.tsx`, `TINTE_PROVEEDORES`): Limpieza cian, Perfumería
  lavanda, Bazar arena (alerta 50), Novedades éxito, Ofertas ámbar, Habituales azul,
  Proveedores neutro.
- Fuera de alcance (no son colores): tipografías del PDF, barra de navegación inferior (la app
  no tiene), radios y alturas. La barra de estado nativa de Android no se tocó.

### Reclamos de la semana de prueba de Freije (09/10/2026)

- **Lista y método POR SEGMENTO a la vista** (`datos/segmentos.ts`, `pantallas/segmentos-ui.tsx`).
  Caso: cliente LIN XUEJUAN (Cipolletti) con ficha general Factura sin lista y por segmento
  L/B y P0 Presupuesto, P+ Factura (Neco). La app mostraba solo lo general ("Factura",
  "Estándar" → chip "STD C/IVA") y el vendedor creía "todo factura". Ahora la ficha, el chip
  del pedido ("NECO C/IVA" o "NECO MIXTO" + detalle "L/B PRES · P0 PRES · P+ C/IVA"), la
  hoja 👤 y la pantalla de confirmar muestran lo que resuelve el motor por segmento
  (`resolverListaSegmentoDefinido`). Sin la réplica de precios la ficha NO muestra lo general.
- **Bug "solo este pedido" descartado** (hoja 👤, `Marco.tsx`): si el vendedor elegía el
  mismo método que la ficha GENERAL, no quedaba como override aunque la ficha por segmento
  dijera otra cosa (por eso el "todo factura" de Freije no se aplicó). Ahora la selección
  arranca en "Como la ficha (por segmento)" y queda como override salvo que los TRES
  segmentos ya vayan así. "Guardar en la ficha" con "Como la ficha" ya no borra la lista.
  La web `/vendedor` tiene el mismo patrón (pendiente aparte).
- **Ningún pedido nuevo con lista o método en blanco** (regla del dueño): el motor marca
  cada renglón `sinLista`/`sinMetodo` (antes el método vacío se cotizaba "Final" en silencio);
  la app no deja confirmar (`faltaListaMetodo` + `mensajeFaltaListaMetodo`, mismo texto que el
  servidor) y el handler `pedido.crear` lo rechaza como regla de negocio. Solo pedidos NUEVOS
  (las ediciones siguen con las condiciones con que se tomaron). Datos al 09/10: 1 cliente
  activo sin método en algún segmento y 206 sin lista en algún segmento (casi todos de
  vendedores que no usan la app; Freije: 1).
- **Saldo de billetera único** (`lib/vendedor/billetera-saldo.ts`): `/api/vendedor/me` tenía
  su propia copia del cálculo (sin las compensaciones del arreglo del 05/10) y el inicio
  mostraba −$674.500 con la billetera en $0. Los dos endpoints llaman a `resumenBilletera`;
  el inicio además lee la MISMA fila de la réplica que la pantalla Billetera. Es de servidor:
  corrige también la APK instalada apenas se despliega.
- **Precios: "+ Comparar" no agregaba columnas** (ni se podía volver a agregar una borrada):
  el set del parámetro `c` se hacía sobre la entrada del overlay y `cerrar()` (atrás) lo
  perdía. Nuevo `useOverlay().cerrarCon(params)` en el core: vuelve atrás y fija los
  parámetros en la entrada de destino. Una combinación repetida avisa en vez de no hacer nada.
- Compatibilidad: `esApkVendedorVieja` trata como regla vieja solo ≤ 0.2.3; cualquier APK
  nueva usa la precedencia nueva del resolver (la que lleva el motor empaquetado).

### Venta a cliente nuevo, ficha por segmento y revisión de oficina (09/10/2026)

Decisiones del dueño: (1) se puede cargar SIN señal; (2) la ficha asigna lista y método
general o por segmento, tal cual el ERP; (3) los pedidos nuevos (de clientes nuevos) pasan
por revisión de la oficina.

- **Venta a cliente nuevo** (`pantallas/pedido-nuevo/VentaNueva.tsx`, entrada "🆕 Cliente
  nuevo" en el inicio y en el selector de cliente del pedido): `/venta-nueva` crea un
  borrador con un id de cliente que todavía no existe (`Borrador.prospecto`: ficha de
  lista/método + columnas para comparar) y abre el catálogo de siempre. Debajo del
  encabezado, columnas lista × método para comparar (como Precios) con el precio de cada
  artículo; la hoja 👤 elige la lista/facturación del cliente, general o por segmento, y los
  precios del pedido cambian al instante. "Siguiente: datos del cliente" →
  `/pedido/nuevo/:id/cliente`: datos OBLIGATORIOS (razón social, IVA, CUIT salvo consumidor
  final, dirección, localidad, teléfono, condición de pago) y se encolan `cliente.crear` y
  detrás `pedido.crear` (FIFO). Si el CUIT ya está en la cartera, ofrece pasar los
  artículos a un pedido de ese cliente.
- **Ficha por segmento** (`clientes/EditorListaMetodo.tsx`, alta y edición): toggles
  "General / Por segmento" para lista y para facturación (como `app/clientes/[id]`). Servidor:
  `lib/vendedor/ficha-listas.ts` valida las 8 columnas (lista solo con permiso y solo listas
  habilitadas; método Factura/Final/Presupuesto) en POST `/api/vendedor/clientes` y PATCH
  `/api/vendedor/cliente/[id]`. Un cambio de ficha hecho en la app rige para los pedidos
  desde que llega al sistema (la ficha en pantalla lo avisa mientras está sin enviar): así lo
  que se ve coincide con lo que reconstruye el servidor a `precios_al`.
- **Revisión de oficina**: estado nuevo `en_revision` (migración
  `20261009c_pedidos_estado_en_revision.sql`). El handler `pedido.crear` lo pone cuando es el
  PRIMER pedido del cliente (en la práctica, el cliente dado de alta en la calle; también un
  cliente del ERP que nunca compró). Es editable, NO es preparable (depósito no lo ve) y la
  oficina lo libera a "pendiente" con el cambio de estado de siempre en /clientes-pedidos
  (filtro "En Revisión"). La app lo muestra "EN REVISIÓN" (pestaña propia en Mis pedidos).
- `pedido.crear` de un cliente inexistente (alta rechazada, p. ej. CUIT repetido) es rechazo
  definitivo con mensaje claro (no traba la cola).

### Datos al…, resumen de cuenta y comprobantes en PDF (14/10/2026)

- **Barra "Datos al …"**: en Vendedor aparece SOLO si el dato tiene más de 15 min (o falló
  el último intento, o nunca se descargó). Core: `Frescura` acepta `soloSiViejo` (se
  re-evalúa cada minuto); Depósito y Chofer siguen igual.
- **Cobrar → pestaña "Resumen"** (entre Facturados y Pendientes): el EXTRACTO del ERP.
  Lógica única en `lib/cuenta-corriente/extracto.ts` (etiquetas y saldo acumulado; lo usa
  también `app/clientes/[id]/cuenta-corriente`) y carga única en
  `lib/cuenta-corriente/extracto-servidor.ts` (lo usa `/api/clientes/[id]/cuenta-corriente`).
  Viaja en la réplica `vendedor_cc` (`movimientos`, en LOTE para toda la cartera: por
  cliente costaba ~4,5 s extra con 91 clientes), así se ve sin señal. Más nuevo arriba;
  cobros en la calle sin verificar en gris (no suman) + saldo proyectado, igual que el ERP.
- **Comprobantes = PDF**: tocar un comprobante (Resumen, comprobantes pendientes de la
  ficha, 📄 en Facturados, detalle del pedido) baja su PDF (el mismo del ERP,
  `/api/comprobantes-venta/:id/pdf` → URL firmada) y lo abre con el visor del equipo,
  listo para compartir. "📤 Compartir varios" = elegir y mandar varios juntos por la hoja de
  compartir de Android. Online-only. Plugin nativo propio `@gm/capacitor-archivos`
  (`GmArchivos`: guardar en la caché de la app → abrir con ACTION_VIEW / compartir con
  ACTION_SEND(_MULTIPLE), por el FileProvider que ya declara la app; borra lo de más de 1 día).
  JS en `@gm/core` (`platform/archivos.ts`, en el navegador abre/descarga) y
  `apps/vendedor/src/datos/comprobantes-pdf.ts`. Nombre del archivo:
  "Presupuesto 0001-00001234 14-10-2026.pdf".

### v0.4.0: cuentas corrientes y precios pendientes (20/10/2026)

- **10 % contado (regla del 07/10)**: la ficha manda `nc_contado` por comprobante
  (`bonificacionPendientePorComprobante`, la misma del ERP): la NC es el 10 % del TOTAL, una
  sola vez, aunque el pago sea parcial. `Cobrar.tsx` la usa; la regla vieja queda solo si el
  servidor no la manda. Comprados: `bonificado_contado` (ya tuvo su NC → la devolución no la descuenta otra vez).
- **Resumen**: la fila del saldo proyectado aparece también si lo único en la calle es un cobro
  o una devolución sin enviar (guardados en el equipo, en gris).
- **Devolución sin enviar** valuada como el servidor: `valorDevolucion` (`@gm/vendedor`,
  `lib/cobranzas/valor-devolucion.ts`) al cargarla → `valor_estimado` en el payload; el overlay usa
  ese valor (antes el bruto).
- **Billetera en dos cajitas**: "💵 Plata de la empresa en tu mano" (`balance` = efectivo − retiros,
  cheques como CANTIDAD) y "👤 Tu cuenta" (`cuenta_personal`: a favor / debés, comisiones ganadas,
  retiros). `cuenta_personal: null` = no vinculada → mensaje + cálculo viejo. Inicio muestra los
  dos números. `datos/billetera.ts` (`billeteraVisible`).
- **Retiro** (`/billetera/retiro`): operación de outbox `retiro.registrar` → `registrarRetiro`
  (`lib/cuenta-corriente/retiro.ts`); sin señal baja `balance` y `a_favor` al instante. La app
  bloquea sin cuenta personal o si supera el efectivo; el servidor manda `SIN_CUENTA_PERSONAL` /
  `RETIRO_SUPERA_EFECTIVO` como rechazo de negocio.
- **Comisiones**: "Para retirar" = `disponible`; en negativo se muestra "📒 Debés".
- **Un cheque = un papel**: lo resolvió el servidor (20ac463). La app no tiene cobro a varios
  clientes y la billetera cuenta los cheques del servidor: no hay doble conteo sin señal.
- **Precios (pendientes del 06/10)**, en 👤 del pedido nuevo:
  - **Descuento general** por segmento solo para el pedido (columna General) y **contado** (☑ Ctdo,
    10 % por segmento: no cambia el precio, la NC se hace al facturar). Viajan en `bonif_pedido`
    con los cuatro tipos completos; si todo coincide con la ficha no viaja nada.
  - **Condiciones por proveedor/marca** del pedido (`CondicionesProvMarca.tsx`): arranca con las de
    la ficha; la lista que viaja es la COMPLETA (`condiciones_proveedor`/`condiciones_marca`). El motor
    ahora respeta esa semántica: si el pedido manda la lista, la ficha no se mezcla (`motor.ts`).
  - **Mercadería por cupo** (`MercaderiaCupo.tsx`, en el carrito): un cupo por origen
    (`todo` / `seg:x` / `prov:id` / `marca:id`, `cuposDelPedido` en `datos/condiciones.ts` con los
    resolvers del motor), monto ≈ % del neto. El vendedor elige QUÉ regalar; las unidades las fija
    el sistema al cerrar el picking. Viaja en `mercaderia_bonificada`. Un cupo sin artículos queda
    pendiente. En pedidos ya enviados lo elige la oficina.
  - **Sin precio base, sin precio**: `calcularPrecioPedido` devuelve 0 si `precio_base` no es > 0
    (salvo precio especial fijo) y `createPedido`/agregar/repreciar rechazan el renglón con
    "… no tiene precio de venta". Réplica: las bonificaciones del cliente incluyen `mercaderia` y `contado`.
- Tests: `mobile/packages/core/test/vendedor-040.test.ts`.

### Pendientes de la prueba de salida (26/10/2026)

Detalle y archivos en `docs/PENDIENTES-APPS-SALIDA.md` ("Hecho por la App Vendedor"). Reglas nuevas:
- **Login**: "Usuario o mail" (las 3 apps, `@gm/core`); sin "@" el servidor resuelve el mail con `lib/usuario-por-nombre.ts`, igual que el ERP.
- **10 % contado al vender**: checkbox en el carrito = `bonif_pedido.contado_todo`; el total en vivo descuenta el 10 % de lo que va contado (la NC/REV sale aparte al facturar).
- **Cuenta del pedido**: el detalle muestra facturado − reversas/NC − pagado − ajuste = debe (`cuenta_pedido`).
- **Plata en mano**: cobro y retiro devuelven la billetera como réplica (no depende de re-leer el dataset entero).
- **Transferencias**: no son plata en mano ni van a la rendición; la billetera las lista con su estado.
- **Deuda vieja que no es comprobante** (`ajustes_apertura`): se ve en Cobrar, no se tilda.

### Segunda prueba de salida (29/10/2026, rama vendedor-p2, 5d16867)

- **Cantidad sin "+" (P2-12):** se carga al salir de la casilla; los botones de la fila no le roban el foco.
- **Pedido limpio (P2-13):** `limpiarArbolesCatalogo()` al montar el pedido en curso.
- **Saldo que se muestra (P2-42):** `saldoVisible(real, proyectado)`: con deuda real nunca se ve "a favor" (el 10 % en camino no es plata a favor).
- **Core:** teclado (`ui/teclado.ts`, lo instala `montarApp`), `CampoMonto` (miles al escribir) y freno de la sincronización (P2-49, `sync/freno.ts`: respeta el 503 "esperá X s", re-sincroniza 60-90 s después de que se calman los cambios y espacia los reintentos tras fallos, tope 10 min; afecta a "Cuándo sincroniza" de §4). Detalle en `docs/PENDIENTES-APPS-SALIDA.md`, "Core para las 3 apps".

### Mis Viajes = calendario de reparto de la oficina (03/11/2026)

Decisión de Juan: **el vendedor ya no crea viajes** ("levantamiento"). La oficina arma el calendario del mes en `/viajes/planificar` (viajes `reparto`: fecha + días + zonas; chofer después) y el vendedor:
- ve en un **calendario mensual** los viajes que tocan zonas donde tiene clientes (de 3 meses atrás a fin del mes que viene), con el **chofer** si ya está asignado;
- entra al viaje: sus pedidos cargados ahí y los clientes de la zona con "🛒 Pedido". El pedido levantado desde el viaje sale con `viaje_id` (`pedido.crear` → `asignarPedidoAlViaje`: solo si el viaje sigue `programado` y el pedido no está en otro; si no, queda suelto y lo asigna la oficina). El carrito avisa "Va en el viaje …" y deja sacarlo;
- cuando el viaje sale, ve cómo fue cada parada de SUS clientes (entregado / no entregado con motivo, cobrado, comprobantes en PDF), con la hoja de ruta del ERP (`armarHojaRuta`) recortada a sus clientes.

Servidor: `lib/vendedor/viajes-reparto.ts` (`listarViajesVendedor`, `detalleViajeVendedor`, `asignarPedidoAlViaje`), rutas `/api/vendedor/viajes` y `/api/vendedor/viajes/[id]` (lecturas de viajes con el cliente admin y filtros explícitos). `POST /api/vendedor/viajes` y el outbox `viaje.crear` rechazan ("Los viajes los programa la oficina"). Réplica `vendedor_viajes`: detalle de todo lo programado de hoy a fin del mes que viene y de lo que está en la calle; el historial se baja al abrirlo. App: `pantallas/viajes/Viajes.tsx`, `datos/calendario.ts`; el inicio muestra los próximos 3 viajes.

### Resultados de las pruebas (21/09/2026)
Mock del ERP (`mobile/scripts/mock-vendedor.mjs`, idempotencia real) con el **catálogo real** de
solo lectura (`fixture-vendedor.mjs`: 1.841 artículos, 86 clientes). Sin datos escritos en producción.

| Prueba | Dónde | Resultado |
|---|---|---|
| Búsqueda global hasta pintar (50 filas) | **NuStar 65-sp**, bundle de producción | ✅ **53–185 ms** ("shampoo" 101 · "deterg" 58 · error de tipeo "lavandna" 185 · sin resultados 160). Motor de búsqueda puro: 1–30 ms |
| Filtro activo: "shampoo" dentro de Kenvue | navegador, datos reales | ✅ 13 resultados, todos Kenvue; 0 de Algabo (que tiene 10) |
| Arranque en frío (proceso muerto desde recientes) | **NuStar 65-sp** | ✅ **0,84 s** con el release v0.2.0 firmado · 1,09–1,31 s con el APK de prueba (debug), sin login |
| Ruta sin servidor: buscar → precio → 2 artículos → confirmar → matar la app → reabrir → reconectar | **NuStar 65-sp** | ✅ pendiente intacto tras matar; al reconectar sincronizó en 3 s, **1 aplicación**, total servidor = total equipo = $ 98.800,80 |
| Interrupción a mitad de pedido | **NuStar 65-sp** y navegador | ✅ "Pedido a medio cargar" con sus 2 artículos |
| Cambio de precio con el equipo sin señal a mitad de pedido | navegador | ✅ el pedido viajó con `precios_al` anterior al cambio y al precio que vio el vendedor; después el equipo recibió el precio nuevo |
| Editar un pedido pendiente (3 → 5 u) antes de sincronizar | navegador | ✅ llega UNA vez con 5 u (mismo `local_id`, 1 creación) |
| Cobro sin señal por el total de una factura | navegador | ✅ "✓ Cuadra", saldo proyectado $ 0 con el real a la vista, pago "⇪ Sin enviar", 1 aplicación; atrás no vuelve al formulario enviado |
| Atrás físico: panel cliente → ficha artículo → árbol proveedor → proveedores → catálogo → inicio → minimiza | **NuStar 65-sp** | ✅ (proceso vivo al minimizar) |
| Atrás: detalle de comisión → pestaña comisiones → inicio; pestañas sin historial | navegador | ✅ |
| Tope de 24 hs: precios envejecidos 25 h sin red → cartel en inicio, catálogo y carrito → pedido → reconectar | navegador | ✅ cartel con el texto exacto; el pedido llegó marcado `precios_garantizados: false`; al sincronizar el cartel desapareció |
| Cobro rechazado por regla de negocio con un pedido encolado DETRÁS | navegador | ✅ pedido → cobro **rechazado** → pedido siguiente aplicado; contador rojo "1 rechazada", motivo visible en el inicio ("el comprobante … está anulado — no se puede cobrar"), "Entendido" lo saca |
| Tests | `cd mobile && npm test` | ✅ 93 (28 de esta sesión: búsqueda, carrito, overlays, `outbox.retirar`, vigencia con tope de 24 hs, clasificación P0001 / transitorio, cola que no se traba + regresión del 500) |
| `npm run typecheck:movil` | raíz | ✅ alcance 0 · mobile 0 · base 75/75 |
| Modo avión con el interruptor del equipo | — | 🟡 "sin señal" se simuló cortando el túnel `adb reverse` (servidor inalcanzable de verdad) para no tocar ajustes del equipo. El camino "red caída según Android" es el de la fundación, ya validado con Chofer y Depósito |
| Backend real (datasets y handlers contra Supabase) | — | 🟡 tipado y tests en verde; **sin ejecutar**: necesita la migración, el deploy en `main` y un usuario vendedor. La re-verificación de precios contra el historial real se ejercita ahí |

### Cheques: foto, OCR y BCRA (23/09/2026 — en `main`, validado en el preview con cheques reales; en la APK desde v0.3.0)

Retrocompatible con la v0.2.3 instalada (misma ruta de OCR y misma
`cobro.registrar`; los campos nuevos son opcionales). Sale en la próxima actualización
batcheada. Lógica compartida en `lib/cheques/` (alias `@gm/cheques`; tests en
`test/cheques.test.ts`), la misma para chofer web, vendedor web y la app.

- **La foto nunca bloquea.** La fila del cheque se crea al instante con la foto (vista
  previa local). El OCR corre en segundo plano y completa SOLO los campos que el vendedor
  no tocó; esos campos quedan en ámbar (`ocr.deOcr`) hasta que los pisa. Si el OCR falla,
  tarda o no lee nada, la fila queda igual y se carga a mano (`marcarFalloOcr` /
  `marcarSinDatos`): ya no existe el cartel "la foto quedó adjunta pero no se registraron
  datos" como callejón sin salida.
- **Sin señal la foto igual se adjunta:** comprimida en el equipo (`@gm/cheques/foto`,
  ~150–300 KB) y guardada en base64 dentro del payload del cobro (`fotos_pendientes`);
  el handler `cobro.registrar` la sube al bucket antes de registrar.
- **Prohibido inventar.** El servidor valida cada dato antes de devolverlo (`sanearCheque`):
  CUIT por dígito verificador (módulo 11), fechas por formato y rango (±400 días; emisión
  no futura), monto por formato y tope, número solo dígitos. Lo que no valida no viaja.
  Se eliminó el "rescate" por regex que tomaba números de cheque como CUIT. El esquema
  JSON de Gemini ahora sí se aplica (`responseSchema`) y el prompt dice "copiá, no completes".
- **BCRA desacoplado.** Al registrar, por cada cheque con CUIT válido se encola
  `bcra.consultar` DESPUÉS del cobro. El cobro cierra sin esperar. El handler consulta vía
  el proxy Edge (las IPs de Lambda están bloqueadas por el BCRA) y **nunca lanza transitorio
  por el BCRA**: si no responde, aplica con `veredicto: "sin_respuesta"` (un transitorio
  frenaría el FIFO del usuario y trabaría los cobros siguientes). El veredicto llega al
  equipo como `resultado` del item enviado y lo muestra `AvisosBcra` (ui.tsx; en Inicio,
  ficha del cliente y cobro) hasta que el vendedor toca "Visto" (`sin_respuesta` ofrece
  "Reintentar" = nueva operación). Funciona igual si se capturó sin señal.
- **Web (chofer y vendedor):** mismas filas y validación; la consulta BCRA corre a nivel
  página (`components/pagos/BcraDeudorChip`: `useConsultasBcra`) y lo que llega después de
  registrar lo muestra `AvisosBcraGlobal` en el layout de `/chofer` y `/vendedor`.

### Puesta en marcha — HECHA (21–23/09/2026)
1. ✅ Preview `37b72ed` verificada por el dueño (importación IA, pedido ERP, bonificados, vendedor web, cobro/anulación) → merge a `main` (`a4371c4`).
2. ✅ Migración `20260921_mobile_vendedor.sql` aplicada por el dueño (`pedidos.movil_local_id` + índice UNIQUE).
3. ✅ Correcciones encontradas contra producción, mergeadas con OK del dueño (`1682a26`): lista de artículos
   comprados (devoluciones) con la FK correcta — **bug preexistente de la web** (`comprobante_venta_id` no existe
   en `comprobantes_venta_detalle`: la lista devolvía 500); parches de réplica de cartera y cuenta corriente
   independientes; mensaje de rechazo sin prefijo duplicado.
4. ✅ NuStar con el release `vendedor-v0.2.2` (arranque en frío 0,83 s). El dueño ingresa una vez.

### Checklist contra PRODUCCIÓN en el NuStar 65-sp (21–23/09/2026) — SUPERADO
Usuario vendedor real del dueño; APK de prueba apuntando a producción (inspeccionable por CDP). Datos marcados
`TEST-VENDEDOR`, registrados por id y borrados al final. Foto de solo lectura: `scripts/foto-vendedor.cjs`.

| Prueba | Resultado |
|---|---|
| Código real de rechazo de `cobranza_crear` | ✅ PostgREST entrega `code: "P0001"` (mensaje con prefijo de la RPC) |
| Réplica real (13 datasets) | ✅ tras el fix de comprados: 11 cuentas corrientes, comprados reales (p. ej. 73 artículos en un cliente) |
| Alta de cliente desde la app | ✅ id generado en el equipo, vendedor y lista Neco correctos |
| Pedido online 001584 | ✅ total equipo = servidor al centavo (renglón por renglón), 0 alertas de integridad (recálculo contra el historial real) |
| **Reintento del pedido** (misma clave, y clave nueva con el mismo `local_id`) | ✅ `duplicado` / `creado:false`: 1 pedido, 2 renglones, 2 kardex, 2 comisiones; stock sin cambios |
| **Modo avión con el interruptor del equipo**: pedido A → cobro de un presupuesto de $ 1.000 → pedido B; matar la app desde recientes; reabrir | ✅ 3 operaciones pendientes intactas; reabrió en frío (0,95 s) sin login |
| Presupuesto anulado en el ERP mientras el equipo estaba sin señal; reconectar | ✅ pedido A (001614) y pedido B (001615) entraron **1 vez**, al centavo, precios verificados, 0 alertas |
| **Cobro rechazado contra la base real** | ✅ rechazado al primer intento ("el comprobante … está anulado — no se puede cobrar"), 0 pagos; **la cola no se trabó** (el pedido B, detrás, entró); aviso rojo en el inicio y contador "1 rechazada" |
| **Limpieza** | ✅ 25 filas borradas por id; foto antes/después de la limpieza: la diferencia es EXACTAMENTE lo borrado (stock de cada artículo, saldo de cada cliente y saldos financieros idénticos); 0 rastros de `TEST-VENDEDOR` |

La foto "antes" original (21/09) no puede coincidir literalmente: entre el 21 y el 23 hubo actividad real (28
pedidos de otros, altas de artículos, bancos, un movimiento de billetera legítimo "a cuenta viaje BAHIA"). Por eso la
prueba de limpieza compara la foto de justo antes de borrar con la de después.
Queda solo lo no reversible: entradas del log `mobile_cambios` (se purgan a los 30 días) y el número de pedido
001584 consumido (salto en la numeración; 001614/001615 se vuelven a usar porque la numeración toma el máximo).
Nota del dato de prueba: el presupuesto se insertó sin asiento en el libro mayor, por eso el saldo proyectado del
cliente de prueba se vio en −$ 1.000 mientras el cobro estuvo sin enviar (esperable con ese dato artificial).

### v0.3.7 (29/10/2026): segunda prueba integral de salida (P2-29, P2-31…P2-35, P2-47)

Detalle en `docs/PENDIENTES-APPS-SALIDA.md`, sección "Segunda prueba integral (28/10) — App Chofer". Tests: `packages/core/test/chofer-p2.test.ts`.

- **Pantalla del viaje (P2-35)**: cliente, dirección, bultos (+ pallets), "COBRAR SÍ O SÍ" y "Confirmar parada";
  arriba, paradas que faltan y plata en mano. El resto vive en la ficha (`Cliente.tsx`). La hoja de resultado
  y "Reabrir" están en `pantallas/ResultadoParada.tsx` (`useResultadoParada`), y las usan las dos pantallas.
- **Cobrar no cierra la parada (P2-33)**: el overlay ya no la cierra y `cierreAConservar` desapareció. La parada cobrada queda en
  "Atendidos, falta confirmar". El servidor todavía la cierra (pendiente de sacar en la ruta del cobro).
- **Devolución contra su comprobante (P2-29)**: `devolucionAplica` en `datos/cuenta-cobro.ts`.
- **Reparto al respaldo (P2-31)**: `comprobantes_ref` en la ficha + `textoReparto` (`datos/devolucion-tope.ts`); la pantalla
  de devolución resuelve el origen de lo que entra desde la ficha.
- **Cliente agregado (P2-34)**: conserva su cuenta si el sync completo borra su fila.
- **Datos al día (P2-47/P2-32)**: `datos/frescura.ts` (`mantenerAlDia`, 5 min); cartel solo si el dato tiene más de 15 min.
- Mock: el cobro no cierra la parada, PRES de respaldo 0002-00000001, reparto de lo devuelto de más y `comprobantes_ref`.

### v0.3.8 (30/10/2026): P2-30 + ícono de "a cobrar"

- **Monto con miles mientras se escribe (P2-30)**: el `MontoInput` de la app usa `CampoMonto` de `@gm/core/ui`.
- **Lista del viaje**: "A cobrar $…" (total_a_cobrar − cobrado) con un ícono de atención rojo si es mayor a cero.
- Teclado: lo maneja el core (`instalarTeclado`, `--gm-teclado`); la app no tiene arreglos propios
  aparte de "Enter cierra el teclado" (`useEnterCierraTeclado`), que el core no hace.

### v0.3.17 (21/12/2026): corregir una devolución ya registrada (pedido de Juan)

Con el viaje abierto, cada artículo de una devolución registrada se cambia (tocarlo, o volver a deslizarlo/buscarlo/escanearlo) o se quita (×). Operación `viaje.devolucion_editar` → `PATCH /api/chofer/viaje/[id]/devolucion/[devolucionId]` (`lib/viajes/devolucion-editar.ts`).

- **Es el estado FINAL del artículo** (`item` o `null`): reenviarla es inocuo. Sin señal va en la cola detrás del alta (el id lo genera el equipo).
- **No se puede** si ya se descontó en un cobro (primero anular el cobro), si depósito ya la revisó o si el viaje se cerró. La app dice por qué (`trabaParaCorregir`) y el servidor lo vuelve a controlar.
- **Quitar el último artículo no borra la devolución**: queda `rechazado` con `MOTIVO_QUITADA` y la app no la muestra. `numero_devolucion` es UNIQUE y las altas de oficina y mostrador numeran contando filas: borrar una las haría chocar.
- Si al quitarla una parada "NO ENTREGAR SIN COBRAR" ya cerrada deja de cumplir, vuelve a pendiente (`lib/viajes/reabrir-parada.ts`, compartido con anular un cobro).
- El alta del chofer ahora numera con el último + 1 y reintenta (= vendedor).

### v0.3.16 (21/12/2026): devolver desde el pedido, buscar y escanear, Cobrar en la lista (pedido de Juan)
- **Lista del viaje**: "💵 Cobrar" al lado de "✔ Confirmar parada" (con anticipado bloqueado ya lo trae su aviso).
- **Modal de devolución** (`DevolucionHoja.tsx`): cantidad (vacía; "Todas (n)" en lo del pedido), precio, condición y motivo, los dos obligatorios. Se abre deslizando el renglón, buscando o **escaneando** (`useLector`). La pantalla y el botón "Devolución" no existen más.
- **Buscador en la ficha** (`datos/buscar-devolucion.ts`): este pedido → lo que el cliente compró → toda la tabla de artículos, **también los dados de baja** (`chofer_articulos` versión 2). Si no es del pedido, avisa "Mercadería vieja".
- **Precio** (= servidor): último precio de venta al cliente (no se toca); si no hay, el precio al que le iría hoy (editable). Sin señal y sin precio en el equipo queda "a definir" y lo pone el servidor.
- **Lista arriba del pedido**, una línea por artículo (descripción, cantidad, total a descontar). Lo cargado vive en localStorage hasta tocar **Registrar devolución**: recién ahí viaja (una operación por pedido de origen), porque una devolución registrada no se puede editar. Cobrar, confirmar la parada y rendir **frenan** si quedó algo sin registrar, con el botón para registrarlo (en rendir, el aviso dice de qué cliente es).
- Servidor: `devoluciones_detalle[].valor` en la ficha (`lib/viajes/valor-renglon.ts`; suma = valor de la devolución al centavo). Sin migraciones. La APK anda con el servidor viejo, pero sin los dados de baja ni el importe por línea de lo ya registrado.
- Escanear es con el lector del NuStar; no hay lectura con la cámara del celular.

### v0.3.15 (14/12/2026): inicio nuevo, Mis viajes y Pagos fuera de un viaje (pedido de Juan)
- **Inicio:** arriba el viaje en curso o despachado; abajo dos botones, **Mis viajes** y **Pagos**. El historial del inicio pasó al calendario.
- **Mis viajes** (`/viajes`): calendario con los viajes del chofer (titular o acompañante; último año y programados), dataset `chofer_calendario`. Próximo ⇒ clientes con el estado de cada pedido o "Sin pedidos cargados"; anterior ⇒ entregado, devuelto, cobrado y rendición. Solo consulta (`ViajeConsulta.tsx`); el detalle se baja al entrar (`chofer_viajes` por id) y necesita señal esa vez.
- **Pagos** (`/pagos`): lo cobrado por el chofer, en un viaje o fuera (`chofer_pagos`, últimos 200), con detalle. **Ingresar pago** ⇒ cliente ⇒ resumen de cuenta ⇒ la MISMA pantalla `Cobrar`.
- **Cobro sin viaje:** `viaje_id = "suelto"` (`SIN_VIAJE`) en `viaje.cobrar` / `viaje.cobro_anular` ⇒ `POST /api/chofer/cobro` y `DELETE /api/chofer/cobro/[pagoId]`; la lógica es una sola, `lib/viajes/cobro-chofer.ts`. El pago queda con `viaje_id` null, `cobrador_tipo` chofer y `creado_por` quien cobró. Ficha: `chofer_viaje_clientes` con id `suelto:<cliente>` + `movimientos` (extracto).
- **Una sola billetera, se rinde todo junto** (regla de Juan, 14/12): con viaje en curso, al cerrarlo entra también lo físico cobrado desde Pagos (`viaje.finalizar` con `incluye_sueltos: true`; sin la marca —web o app vieja— lo suelto queda en la billetera). Sin viaje en curso, Billetera ⇒ "Rendir" (`pagos.rendir` ⇒ `POST /api/chofer/rendir`). Transferencia y echeq nunca entran: van a /caja para confirmar.
- Sin migraciones. **El servidor tiene que estar publicado antes que la APK** (datasets y rutas nuevos).

### v0.3.12 (19/11/2026): condiciones de pago, fase 4 (freno de anticipado y vencimientos)

- **Anticipado sin cobro** (`anticipado_sin_cobro` de la hoja): la parada muestra "Este cliente paga por ANTICIPADO:
  registrá el cobro antes de entregar." con un botón directo a Cobrar; solo se puede cerrar como "no entregado". Un cobro
  del cliente en el viaje, aunque esté en la cola sin enviar, la habilita (`anticipado_bloqueado` en `datos/overlay.ts`,
  regla `anticipadoSinCobro` de `@gm/cobro`). El 409 `ANTICIPADO_SIN_COBRO` del servidor llega como rechazo con su texto.
- **Cobro**: condición del cliente arriba ("Cuenta corriente 30 días · Cheques de 60 a 90 días"), la del pedido si es
  distinta, y el vencimiento de cada comprobante ("Vence 25/11/2026" / "VENCIDO" en rojo, `vencimientoComprobante`).
  Servidor: `condiciones` en la ficha (`lib/mobile/sync/condiciones-chofer.ts`).

### v0.3.10 (03/11/2026): resumen de cuenta de cada comprobante en el cobro

- Debajo de cada comprobante con movimientos: total, devoluciones, "Total", 10 % contado (el ya hecho y el de este
  cobro si se marcó), pagos con fecha, otros créditos y "Debe" (`resumenComprobante` en `datos/cuenta-cobro.ts`;
  lo que no cierra con el saldo del servidor queda como "Otros ajustes").
- Servidor: `cuenta_comprobantes` en la ficha (`lib/mobile/sync/cuenta-comprobantes.ts`): imputaciones confirmadas
  por comprobante. Un refacturado abre el crédito de la anulación en lo que traía el anulado ("Pago (en PRES 0028)").

### v0.3.9 (03/11/2026): cobro más limpio y comprobantes para compartir (pedido de Juan)

- **Cobro** (`SelectorCuenta.tsx`): "Seleccionar todo" es un botón chico; "10 % contado" y "Descontar devoluciones" son
  un renglón con su interruptor y el monto. "Agregar cliente para cobrar" es un botón: el buscador aparece al tocarlo.
  Los pedidos ya saldados no se muestran. Los comprobantes se ven siempre debajo de su pedido.
- **Tocar el pedido** abre su detalle (`PedidoDetalle.tsx`, hoja `?ver=pedido:<cliente>|<pedido>`) con "deslizá para
  devolver" (`RenglonesPedido.tsx`, también lo usa la ficha) y "📄 Comprobantes". Los renglones de los pedidos de antes
  llegan en `detalle_pedidos` (`detallePedidosDe` en `lib/mobile/sync/chofer.ts`, una consulta, hasta 10 pedidos).
  Ir a la devolución desde el cobro no pregunta "¿Descartar?": el borrador del cobro queda (`useBloqueoSalida` → `permitir`).
- **Tocar un comprobante** baja su PDF (`/api/comprobantes-venta/:id/pdf`) y lo abre con el visor del equipo, que trae
  "compartir" (`datos/comprobantes-pdf.ts`, plugin `@gm/capacitor-archivos` como la app vendedor; necesita señal).
- **Ficha**: "📄 Comprobantes" junta en un PDF lo valorizado del pedido (facturas, presupuestos, NC y reversas:
  `/api/comprobantes-venta/pedido/:id/pdf`); el remito queda como link chico.

### Probar sin backend
`cd mobile && node scripts/fixture-vendedor.mjs` (una vez; solo lectura; el JSON tiene datos reales
de clientes y está en `.gitignore`) → `node scripts/mock-vendedor.mjs` (3998) →
`apps/vendedor/.env.development.local` con `VITE_API_BASE=http://localhost:3998` →
`npm run dev:vendedor` → http://localhost:5174 (cualquier email, contraseña "x"). Atajos:
`/__mock/red?on=0|1`, `/__mock/precio?sku=&base=`, `/__mock/estado-pedido?numero=&estado=`,
`/__mock/estado`, `/__mock/reset`. En el equipo: `VITE_API_BASE=http://localhost:3998 npx vite build`,
`GM_DEV_HTTP=1 npx cap sync android`, `gradlew assembleDebug`, `adb reverse tcp:3998 tcp:3998`,
`adb install`. Con `GM_DEV_HTTP=1` el WebView queda inspeccionable (chrome://inspect); el script de
release borra esa variable: un release nunca lo lleva.

---

## 19. Chofer (com.gm.chofer) — Sesión 2

Réplica fiel de `app/chofer/` (sin funciones nuevas), offline-first: **el viaje completo del
día está en el equipo antes de salir** y el chofer opera todo el reparto sin señal. Código:
`mobile/apps/chofer/src` (`datasets.ts`, `datos/` = overlay puro + hooks + borrador de
devolución, `pantallas/`, `rutas.tsx`, `ui.tsx`, `tema.css` = barra azul del módulo web).
Servidor: `lib/viajes/cliente-viaje.ts`, `lib/mobile/{sync,outbox}/chofer.ts`.

### Datos
| Dataset | Modo | Refresco | Contenido |
|---|---|---|---|
| `chofer_me` | snapshot | 5 min + al entrar al inicio + tras iniciar/finalizar | = GET `me` (identidad, viaje activo, historial) |
| `chofer_viajes` | snapshot + parcial | 5 min · al abrir un viaje con señal se re-lee SOLO ese viaje | hoja de ruta calculada (= GET `viaje/[id]` **sin iniciar**): paradas con instrucción de oficina, pedidos, remitos, pagos, plata del viaje |
| `chofer_viaje_clientes` | snapshot + parcial | 10 min · al abrir la ficha con señal se re-lee SOLO ese cliente · las que faltan se bajan de a 25 | una fila por parada de los viajes operables (despachado/en_curso/en_rendicion): ficha (= GET `cliente/[clienteId]`) + `cobro` (comprobantes cobrables, pedidos, facturados, dto. hecho: lo que el selector web leía con supabase-js) + `comprados` (último precio facturado por artículo) |
| `chofer_billetera` | snapshot | 10 min + al entrar + tras cada cobro/anulación/gasto/cierre | = GET `billetera` |
| `chofer_catalogos` | snapshot | 60 min | cuentas bancarias destino |
| `chofer_clientes` | snapshot | 30 min | todos los clientes activos con saldo del libro (cobro conjunto en la calle) |
| `chofer_articulos` | delta (`articulos`) | 60 min | catálogo vendible (mismo cargador que el vendedor), para buscar un artículo a devolver |

Dependen del chofer ⇒ `replicaPorUsuario` default. Cada operación aplicada vuelve con el **parche** de
la hoja de ruta, de la ficha de los clientes tocados y de la billetera (`lib/mobile/outbox/chofer.ts`):
la pantalla nunca "vuelve atrás" entre el envío y el próximo sync.

### Descarga del viaje ("viaje descargado ✓")
El inicio y el viaje muestran **"✓ Viaje descargado (N clientes) · datos al hh:mm"** solo cuando la
ficha de TODAS las paradas está en el equipo (`estadoDescarga`); si no, un cartel ámbar
"Viaje a medio descargar: faltan N fichas… no salgas a ruta" con **Descargar ahora** (re-sync
completo). Con señal, las fichas que faltan se piden solas de a 25 (`replica.refrescarIds`).
Una parada sin ficha igual se puede abrir: se arma una ficha PARCIAL con lo de la hoja de ruta
(nombre, dirección, saldo, cobrado) y se puede cobrar **a cuenta** (sin imputar).

### Abrir el viaje lo inicia
En la web, leer la hoja de ruta pasa el viaje de `despachado` a `en_curso` (sello `iniciado_at`).
La réplica lo lee con el header `x-gm-sin-iniciar` (descargar ≠ salir a ruta) y la app encola
`viaje.iniciar` la primera vez que el chofer ENTRA al viaje, con o sin señal.

### Plata sin señal: cero ambigüedad
Overlay puro (`datos/overlay.ts`, tests en `test/chofer-overlay.test.ts`): lo que ve el chofer =
réplica + sus operaciones sin enviar, con la marca **"⇪ sin enviar"** en cada lugar donde hay plata:
- Parada: cobrado, "N sin enviar", devuelto, resultado; "cobrar sí o sí" se recalcula con lo cobrado acá.
- Plata del viaje: cobrado en efectivo/cheques/transferencias, gastos y **efectivo en mano** ("⇪ incluye N cobro(s) y N gasto(s) sin enviar").
- Ficha: cobros registrados (sin enviar / enviando / rechazado), devoluciones "sin enviar", **lo imputado queda reservado** (`en_cobro`: no se cobra dos veces el mismo comprobante), anticipos marcados, devolución descontada.
- Billetera: efectivo en mano con lo cobrado y gastado sin enviar; cada cobro con su estado (EN MANO · SIN ENVIAR / EN MANO / RENDIDO · ESPERANDO OFICINA / CONFIRMADO / RECHAZADO POR OFICINA con el motivo).
- Una operación **rechazada** por el servidor no suma en ningún lado: se ve en rojo en el inicio, el viaje, la ficha y la billetera hasta "Entendido".

### Anular / editar un cobro
"Editar cobro" en la web = abrir otro cobro (la lista lo llama así): se mantiene. La anulación
(DELETE `cobro/[pagoId]`, que la web tenía como endpoint sin botón) está en la ficha, por cobro
`pendiente_rendicion`, mientras el viaje admite cobros:
- cobro que **todavía no salió del equipo** ⇒ `outbox.retirar`: se resuelve en el equipo, nunca viaja ("Cobro descartado: nunca llegó al sistema"); si justo se está enviando, se pide reintentar en unos segundos;
- cobro **ya en el servidor** ⇒ `viaje.cobro_anular` (FIFO); rechazo si oficina ya confirmó la rendición.

### Cierre del viaje sin señal
"Rendir viaje" valida en el equipo lo mismo que el servidor puede saber sin datos nuevos: titular,
viaje en curso, **ninguna parada sin resolver** (con los resultados marcados acá). Encola
`viaje.finalizar` con el efectivo declarado; la app pasa a "EN RENDICIÓN · **CIERRE SIN ENVIAR**"
(inicio y viaje) hasta que sale. El servidor confirma lo que solo él sabe: estado real del viaje,
qué cobros entran a la rendición (`rendicion_crear`); si otra persona ya lo rindió ⇒ éxito
(duplicado); si quedaron paradas pendientes en el servidor ⇒ rechazado y visible.

### Cheques (mismo flujo que la web y la app Vendedor)
`@gm/cheques`: la foto abre la fila al instante; el OCR corre en segundo plano con señal
(`/api/pagos-clientes/ocr`) y completa solo lo que el chofer no tocó (ámbar); sin señal la foto
queda comprimida en el equipo y sube adentro del cobro (`fotos_pendientes`, las sube el handler).
Al registrar, por cada cheque con CUIT válido se encola `bcra.consultar`; el veredicto llega como
aviso (inicio, viaje, ficha, cobro) hasta "Visto"; sin CUIT válido ⇒ aviso "sin control de riesgo".
**A diferencia de la web**, no hay consulta BCRA en vivo mientras se tipea el CUIT (sería una
llamada online desde un formulario que tiene que andar sin señal): siempre por la cola.

### Navegación — matriz del botón atrás
Verificada en navegador (`history.back()`); el botón físico del NuStar usa la misma decisión (core).
Replace = no agrega historial. **Atrás con un cobro o una devolución a medio cargar pide
confirmación** (`useBloqueoSalida` = `useBlocker` de react-router: bloquea también el atrás físico).

| Pantalla | Ruta | Atrás va a |
|---|---|---|
| Inicio | `/` | **minimiza** (proceso y outbox vivos). No existe ruta del ERP |
| Cerrar sesión (hoja) | `/?ver=salir` | cierra la hoja |
| Mis viajes | `/viajes` (`?mes=` `?dia=` replace) | Inicio |
| Pagos · detalle | `/pagos` · `/pagos/:pagoId` (`?ver=anular`) | Inicio · Pagos |
| Ingresar pago · cuenta · cobrar | `/pagos/nuevo` (`?q=` replace) · `/pagos/nuevo/:cid` · `…/cobrar` | Pagos · buscador · cuenta |
| Billetera | `/billetera` (`?tab=` replace; `?ver=rendir` hoja) | pantalla anterior |
| Cargar un gasto (hoja) | `/billetera?ver=gasto` · `/viajes/:id?ver=gasto` | cierra la hoja |
| Viaje (hoja de ruta, próximo o anterior) | `/viajes/:id` | pantalla anterior (Inicio o Mis viajes) |
| Resultado de parada (hoja) | `?ver=parada:<paradaId>` | cierra la hoja |
| Reabrir parada (confirmación) | `?ver=reabrir:<paradaId>` | cierra la hoja |
| Rendir viaje (hoja) | `?ver=rendir` | cierra la hoja · Rendir ⇒ **Inicio (replace)** |
| Ficha del cliente | `/viajes/:id/clientes/:cid` | Viaje (padre lógico si se abrió directo) |
| Anular cobro (confirmación) | `?ver=anular:<pagoId>` | cierra la hoja |
| Cobrar | `/viajes/:id/clientes/:cid/cobrar` (`?abierto=` `?cli=` replace) | Ficha — con datos cargados: **"¿Descartar el cobro?"** (Seguir acá / Descartar) |
| Diferencia al registrar (diálogo) | `…/cobrar?ver=diff` | cierra el diálogo |
| Cobro registrado | — | **replace** a la Ficha (atrás desde la ficha va al viaje, nunca a un cobro ya enviado) |
| Devolver un artículo (modal, v0.3.16) | `?dev=art:<articulo>\|<pedido>` (parámetro propio: también se abre encima de `?ver=pedido:…` en el cobro) | cierra el modal; lo ya agregado sobrevive (localStorage) |
| `/viajes/:id/clientes/:cid/devolucion` | ya no existe: redirige a la Ficha | — |
| Operaciones pendientes | `/pendientes` (core) | la pantalla anterior |

Desde la lista del viaje, "Cobrar" va DIRECTO a esa pantalla (en la web abría la
ficha con el sheet): atrás vuelve al viaje.

### Diferencias con la web (impuestas por navegación / offline / plataforma)
- Encabezado del core (atrás · En línea/Sin red · ⇪) + `<Frescura>`; `alert()`/`confirm()` ⇒ toast y hojas con historial.
- Los tres sheets de la web son rutas (cobrar, devolución) o hojas con historial (parada, gasto, rendir).
- Los botones Devolución/Cobrar del pie de la ficha se muestran siempre que el viaje admita cobros (la web los ocultaba tras el primer cobro, pero la lista del viaje igual ofrecía "Editar cobro").
- Anular un cobro tiene botón (la web solo tenía el endpoint).
- Transferencia: selector de cuenta destino (la web del chofer no lo tenía y `faltantes()` la rechazaba siempre; **corregido también en la web**, ver abajo).
- Precio de la mercadería vieja: del último facturado replicado; nunca facturado ⇒ precio vigente con señal, o carga manual (campo en ámbar) sin señal.
- OCR de cheques/tickets, PDF de remitos: online-only, deshabilitados sin red con el motivo a la vista. La foto del cheque sí se adjunta sin señal. "Hoja PDF" no está (la hoja es la pantalla).
- Pedidos ya anticipados se muestran con "ya anticipado" pero siguen seleccionables (= web).
- Búsquedas de clientes (cobro conjunto) y artículos (devolución) son locales (todas las palabras, sin acentos, código exacto primero) en vez del motor híbrido.

### Bugs de la web encontrados (corregidos, retrocompatibles)
1. **Cobro y anulación del chofer devolvían 500 ante un rechazo de negocio** de `cobranza_crear`/`cobranza_anular` (comprobante anulado, no es del cliente…). Para la web era solo un mensaje; para una cola con reintentos era un bloqueo eterno del FIFO. Ahora 422 `regla_negocio` (§10).
2. **Transferencias imposibles en el cobro web del chofer**: `MetodoPagoCard` no tenía cuenta destino y `faltantes()` la exige. Agregado el selector (GET `/api/chofer/cuentas-bancarias`).
3. `GET viaje/[id]` iniciaba el viaje como efecto secundario de LEERLO: cualquier lector (la réplica, un refresco) habría "salido a ruta". Ahora el inicio es explícito (header + `viaje.iniciar`).

### Resultados de las pruebas (23/09/2026, contra `mock-chofer.mjs`; en el NuStar pendiente)
| Prueba | Resultado |
|---|---|
| Descarga: inicio y viaje con "✓ Viaje descargado (6 clientes)" | ✅ |
| Abrir el viaje ⇒ `viaje.iniciar` aplicado 1 vez, `iniciado_at` sellado | ✅ |
| **Modo avión (mock sin red)**: cobro parcial $5.000 con "dejar saldo pendiente", devolución de un renglón del pedido (precio y cantidad del pedido), anular el cobro sin enviar (retirado, nunca viajó), anular un cobro del servidor, cobro nuevo, gasto $12.000, cierre de las 6 paradas (2 con motivo "no cobró" obligatorio), rendir | ✅ 11 operaciones en cola; parada, ficha, plata del viaje y billetera con las marcas "sin enviar" |
| Interrupción: recarga con 11 pendientes | ✅ 11 intactas, "CIERRE SIN ENVIAR" en el inicio |
| Reconexión + Enviar ahora | ✅ 12 claves aplicadas **1 vez** cada una, en orden FIFO (devolución antes que el cobro que la descuenta, paradas antes que el cierre) |
| Servidor tras la sync | ✅ viaje `en_rendicion` con `finalizado_at`; 6 paradas `entregado` con sus motivos; cobro nuevo `pendiente_rendicion` con la imputación; cobro anterior `anulado`; DEV-00043 registrada 1 vez y descontada; gasto 1 vez; rendición abierta con el pago declarado |
| **Efectivo en mano**: app $43.000 = fondo $50.000 + cobrado $5.000 − gastos $12.000 = `efectivo_declarado` del servidor | ✅ |
| Atrás: inicio → viaje → ficha → cobrar (idx 1-2-3); atrás con monto cargado ⇒ hoja "¿Descartar el cobro?"; Seguir acá conserva el monto; Descartar ⇒ ficha ⇒ viaje ⇒ inicio | ✅ |
| `npm test` (128) · `npm run typecheck:movil` | ✅ en verde |

### Correcciones tras la prueba del dueño en la preview (24/09/2026, misma rama)
1. **Cheque duplicado = rechazo definitivo con mensaje claro.** La unicidad de `cheques` (SQLSTATE 23505)
   devolvía 500 con el texto crudo de Postgres. Ahora `errorDeRpcCobranza` / `crearCobranza`
   (`lib/cobranzas/errores.ts`, `crear.ts`) lo convierten en `ErrorReglaCobranza` (422 `regla_negocio`,
   no reintentable) con el texto "El cheque N° X (Banco) ya está registrado: está en el cobro del
   dd/mm/aaaa a CLIENTE (estado)…". Cubre las 4 superficies: chofer web y vendedor web (sus routes ya
   mapean `ErrorReglaCobranza` → 422) y las dos apps (`llamarRuta`: 4xx ⇒ rechazado, nunca traba el FIFO).
   Tests: `test/cheques-duplicado-fechas.test.ts`.
2. **Fechas dd/mm/aaaa.** `<input type="date">` pintaba mm/dd/aaaa según el idioma del navegador. Reglas
   puras en `lib/cheques/validar.ts` (`fechaIsoAAR`, `autoFormatoFechaAR`, `fechaARAIso`); web: `DateInputAR`
   en el cobro del chofer y del vendedor; apps: `FechaInput` (chofer y vendedor). Auditoría de solo lectura
   de los 436 cheques: ningún cheque de terceros con día/mes cruzados; 2 cheques PROPIOS de julio (CREDICOOP
   N° 1 y N° 3) tienen emisión posterior al vencimiento (no vienen de este flujo; informados al dueño).
3. **Navegación post-cobro.** Cobrar/devolución desde la hoja de ruta vuelve a la hoja de ruta, posicionada en
   la parada (`CLAVE_VOLVER_A_PARADA`); desde la ficha vuelve a la ficha. Convención §8: atrás = pantalla
   anterior; el formulario y el diálogo de diferencia no quedan en el historial.
4. **Cheque "preso"** (registrado en un cobro: no se elimina y la unicidad impedía re-ingresarlo).
   Circuito aprobado por el dueño e implementado (28/09/2026):
   - Antes de enviar el cobro, quitar un cheque es libre (fila del formulario / `outbox.retirar`).
   - Después, un cheque se saca SOLO anulando el cobro por `cobranza_anular` (reversa completa:
     imputaciones, billetera, cartera → estado `ANULADO`; la foto queda en `pago_comprobantes` y el
     veredicto BCRA en el outbox). No existe DELETE de cheques en ninguna superficie (verificado:
     solo los scripts de reset de 08/2026).
   - Migración `supabase/migrations/20260928_cheques_unicidad_parcial.sql` (APLICADA por el dueño el 29/09/2026; antes pendiente de aplicar por el
     dueño): reemplaza la UNIQUE (banco, numero, monto, fecha_vencimiento) por el índice parcial
     `ux_cheques_vivos` con las mismas 4 columnas `WHERE estado <> 'ANULADO'`, y borra el índice
     duplicado `idx_cheques_proveedor`. Se conservan las 4 columnas porque el número de cheque es único
     por CUENTA, no por banco, y la tabla no guarda el CUIT/cuenta del emisor.
   - El mensaje de duplicado busca el cheque por la clave real y, si el existente está ANULADO, lo
     dice (con la migración aplicada ese caso ya no choca; si choca, falta aplicarla).
Limpieza de las pruebas del 24/09 (viaje OLAVARRIA · 25/09) + el cobro con el cheque del OCR del 23/09:
borrado por id con guardas y compare-and-set de saldos (billetera y caja), foto antes/después; el viaje
volvió a `programado` con sus 3 paradas pendientes. NO se tocó el pago de oficina 499f4c06 (confirmado:
libro mayor, recibo, kardex; zona de caja de la otra sesión).

### Segunda tanda tras la prueba del dueño (28/09/2026, misma rama)
1. **Devolución desde el viaje parte del pedido** (app `Devolucion.tsx` y chofer web, sheet Devolución):
   sección "Artículos del pedido #N" con botón "↩ Devolver" por renglón (trae cantidad y precio del
   pedido; después se corrige la cantidad); la búsqueda por SKU queda como "Otro artículo (que no está
   en este pedido)".
2. **10% contado.** (a) Toggle "10% contado a todo" con el mismo formato y ubicación que "Incluir
   devoluciones como crédito" (inmediatamente debajo), en app y web (`ComprobantesSelector` con
   `contadoEnBarra={false}`: el padre pinta el toggle y el selector lo sigue). Aplica solo a los
   comprobantes seleccionados que aún no lo tienen; los checks individuales siguen coherentes.
   (b) **Regla en el servidor: un comprobante jamás recibe el 10 % dos veces.** Detección única en
   `lib/comprobantes/ya-bonificados.ts` (la misma que usa la NC al confirmar): un comprobante "ya lo
   tiene" si una NC/REV de bonificación viva (no anulada) le está imputada como crédito
   (`imputaciones.credito_comprobante_id`) o lo menciona por número en sus observaciones ("Bonificación
   contado…", legado). `lib/cobranzas/contado-duplicado.ts` lo aplica al REGISTRAR el cobro (routes
   `chofer/viaje/[id]/cobro` y `viajante/cobro`): si TODOS los seleccionados ya lo tienen ⇒ 422
   `regla_negocio` (rechazo definitivo, no reintentable); si solo algunos ⇒ se registra y responde
   `aviso_contado` / `avisosContado` diciendo a cuáles no se aplica. Tests:
   `test/contado-duplicado.test.ts`. La interacción 10 % ↔ devoluciones-crédito NO se tocó (otra sesión).
3. **Sin `alert()` nativo.** `components/pagos/aviso-inline.tsx` (`useAvisoInline`, `dejarAvisoPagina`):
   banner propio en pantalla (rojo queda hasta cerrarlo, verde se va solo) en chofer web y vendedor web;
   las apps ya usaban `Rechazos`/toast.
4. **La X quita una fila de cheque siempre** (app `Cobrar.tsx` y chofer web), también si es el único
   método: queda una fila de efectivo vacía. Antes la X del último método no existía y un cheque
   rechazado quedaba atrapado en el formulario.
5. **Chofer WEB post-cobro:** vuelve a la hoja de ruta posicionada en la parada (`#parada-<clienteId>`)
   con el aviso de éxito. (Superado el 29/09: ahora cobrar CIERRA la parada, ver más abajo.) En la tanda 2 "Cerrar parada" era la
   acción aparte (en "Visitados · falta cerrar la parada"), igual que en la app.
### Bugs de la segunda pasada del dueño (29/09/2026, misma rama)
Reglas puras nuevas en `lib/cobranzas/reglas-cobro.ts` (alias `@gm/cobro`: servidor, web y app usan el
mismo código). Tests: `test/contado-ajuste.test.ts`.
1. **"10% contado a todo" tildaba pedidos NO seleccionados.** El toggle marcaba el 10 % en todos los
   pedidos sin facturar de la lista y `pedidos_contado` viajaba con todos: el servidor les ponía
   `pago_contado_10` + `anticipo_pago_id` aunque no se cobraran (bug anterior a la tanda 2, heredado de
   la barra del selector). Ahora: el toggle aplica solo a lo seleccionado; con el toggle activo, lo que
   se selecciona recibe el 10 % y lo que se deselecciona lo pierde; al servidor viajan solo los
   seleccionados (`pedidos_contado`) más los anticipos (`pedidos_anticipo: [{pedido_id, monto}]`), y la
   route marca únicamente los que están en la selección y son del cliente del cobro. Una APK anterior
   (sin `pedidos_anticipo`) conserva el comportamiento previo.
2. **Tope del ajuste por redondeo.** (a) La base daba $0 porque se calculaba sobre las imputaciones a
   COMPROBANTES y los anticipos a pedidos sin facturar no viajan como imputaciones: con solo pedidos
   seleccionados, 1 % de 0 = 0. Base nueva = comprobantes + anticipos (piso: lo que había que
   entregar). Mismo arreglo en `viajante/cobro`. (b) El tope del 1 % aplica SOLO al ajuste en contra
   (perdonar saldo): si lo supera, 422 `regla_negocio`. El sobrante JAMÁS rebota: hasta el 1 % se
   puede tomar como ajuste a favor; por encima no se ofrece y, si llegara igual, el servidor lo deja a
   cuenta del cliente y responde `aviso_ajuste`.
   NO se tocó `app/api/pagos-clientes` ni `components/caja/*` (zona de la otra sesión): ahí el tope
   sigue aplicando en los dos sentidos.
### Cobrar cierra la parada (regla del dueño, 29/09/2026, misma rama)
Registrar un cobro significa que la parada está FINALIZADA. Regla pura `cierreDeParadaPorCobro` en
`lib/cobranzas/reglas-cobro.ts` (`@gm/cobro`), la misma en el servidor y en la app. Tests en
`test/chofer-overlay.test.ts`.
- **Servidor** (`POST chofer/viaje/[id]/cobro`): si la parada del cliente estaba `pendiente` y el viaje está
  `despachado`/`en_curso`, queda `entregado` con todos sus bultos (o `solo_cobro` si no llevaba
  mercadería). Responde `parada_cerrada`. Nunca pisa un resultado ya cargado (parcial, no entregado) y
  nunca hace fallar el cobro: si el cierre falla, la parada queda en "Visitados · falta cerrar la parada".
- **Cobro parcial cierra igual.** Con "cobrar sí o sí" sin alcanzar el mínimo no bloquea: cierra y deja
  constancia automática en `motivo_no_cobro` ("Cobró $X de $Y exigidos…").
- **Anular o modificar un cobro NO reabre la entrega.** La anulación en el servidor no toca
  `viajes_paradas`. En la app, el cobro que nunca salió del equipo se descarta de la cola: si era lo que
  cerraba la parada, `cierreAConservar` encola ese cierre como `viaje.parada` propio. La parada solo
  vuelve a pendiente con "Reabrir parada".
- **App sin señal:** el overlay cierra la parada al instante con el cobro en la cola, respetando el orden
  (un resultado de parada cargado DESPUÉS del cobro manda).
- **No cierra:** el cliente extra de un cobro conjunto (el chofer no estuvo en esa parada), la devolución
  sola, ni un cobro con el viaje ya `en_rendicion`.
- "Cerrar parada (entregado / no entregado)" queda para cuando NO hubo cobro, y para el parcial.

### Tanda final (01/10/2026): cobro conjunto, ficha, fecha del viaje
**Cobro CONJUNTO (un pago físico que cubre a varios clientes).** Caso real: el cliente de la parada
tiene otro local y paga los dos con UN cheque. Modelo del vendedor: un pago por cliente bajo una
cabecera `cobranzas`.
- Reglas puras en `lib/cobranzas/cobro-conjunto.ts` (`@gm/cobro/conjunto`): a cada cliente agregado se
  le cobra EXACTAMENTE lo que suma su cuenta; la diferencia (falta, sobra, ajuste) es siempre del
  principal. Los medios se reparten EN CASCADA, al centavo (`repartirMetodos`): un cheque solo se parte
  si cruza de un cliente a otro; pedazos de igual importe llevan sufijo " (2)" en el número (la unicidad
  de cheques es banco + número + importe + vencimiento).
- Servidor: `POST chofer/viaje/[id]/cobro` con `clientes_extra`. Agregados primero y el principal al
  final (el único que cierra su parada); si uno falla, los pagos ya creados en ese envío se anulan.
  Cada cliente pasa por el mismo camino que un cobro simple (`cobrarUno`): el reparto de la
  imputación con 10 % mezclado es del servidor (otra sesión) y acá solo se consume.
  `cobros_extra` (APK ≤ 0.2.1: otro cliente con un monto en efectivo) sigue funcionando.
- App: `datos/cuenta-cobro.ts` (lógica pura de la cuenta de un cliente) + `pantallas/SelectorCuenta.tsx`
  (la MISMA pantalla para el principal y cada agregado: pedidos, comprobantes, devoluciones, 10 %).
  La cuenta del agregado sale de `chofer_viaje_clientes`: si es otra parada del viaje ya está en el
  equipo (sin señal anda); si es de afuera, se pide con `refrescarIds` y hace falta señal (dicho en
  pantalla; sin señal solo se le puede tomar plata a cuenta). El overlay muestra a cada cliente SU parte
  y cuenta la plata una sola vez por medio físico.
- Web: `components/chofer/cuenta-agregada.tsx`. Tests: `test/cobro-conjunto.test.ts`.
- Limitación conocida: el pago de un cliente agregado de AFUERA del viaje no tiene ficha en la app para
  anularlo desde el equipo (se anula desde oficina).

**CORRECTIVO OBLIGATORIO DEL PRIMER BATCH — un cheque es UN papel (dueño, 01/10/2026).** Partir el
cheque en una fila de cartera por cliente (y el sufijo " (2)") es un parche avalado SOLO para la pasada
del 01/10. El cheque se endosa entero a un proveedor: en cartera tiene que haber **UNA fila por el total
del cheque**, y el reparto entre clientes vive en las imputaciones/detalles de cada pago (cada pago
referencia el mismo `cheque_id` con su parte). Alcance del correctivo:
- Chofer (app y web): `repartirMetodos` + `cobrarUno` de `POST chofer/viaje/[id]/cobro`.
- **Vendedor web y app Vendedor: mismo bug, ya en producción.** `app/api/viajante/cobro/route.ts`
  prorratea CADA medio entre los clientes (`proporcion = montoPago / totalMetodos`) y crea un `cheque`
  por cliente con el monto proporcional: un cheque de un cobro a N clientes queda como N cheques en
  cartera, ninguno por el importe del papel. Va en el mismo batch.
- Al corregir: anular el pago de un cliente no puede anular el cheque si otro pago lo sigue usando;
  migrar los cheques ya partidos (los " (N)" del chofer y los prorrateados del vendedor); la unicidad
  (banco + número + importe + vencimiento) vuelve a ser la del papel.

**ECHEQ EN LA CAPTURA — clasificación automática por OCR (dueño, 02/10/2026, mismo batch).** Un echeq
no es un papel: es un comprobante digital con formato propio. Regla: el OCR debe CLASIFICAR el documento
(echeq vs cheque físico) y marcar el tipo solo — leyenda "ECHEQ"/"cheque electrónico", formato de
comprobante bancario, numeración típica — con el campo visible y corregible por el usuario. **Nada de
depender de que el vendedor toque un switch** (caso real GRUPO HEMA 02/10: un echeq de $16,1M cargado
como cheque físico quedó invisible para oficina y el flag `es_echeq` apagado). Aplica a las CUATRO
superficies (vendedor web/app, chofer web/app). Contexto backend ya resuelto en main + migración
`20261002_cobranza_confirmar_echeq_color.sql`: `pagos_detalle.color_cheque='ECHEQ'` es marcador de
canal (no color de dinero — el enum es BLANCO/NEGRO/PENDIENTE), la confirmación lo sanea a BLANCO y
marca `cheques.es_echeq`; /caja lo acepta directo ("Aceptar echeq") debitando la billetera del
cobrador sin pasar por rendición.

**Ficha del cliente** (`lib/viajes/cliente-viaje.ts`): admite VARIOS pedidos del mismo cliente en el
viaje (se leía con `maybeSingle()`: con dos, la ficha quedaba sin pedido ni nombre); el nombre sale de
`clientes` (incluye `nombre_razon_social`); la hora de los cobros del servidor va con zona (se veía en
UTC). **Hoja de ruta:** solo débitos vivos como comprobantes del pedido (la NC de una factura anulada
daba total negativo).

**ERP:** la fecha del viaje (alta y edición) usa `DateInputAR` (dd/mm/aaaa; el `type="date"` agendó
"01/10" como 10 de enero). `DateInputAR` ya no borra lo tipeado al editar ni emite fechas imposibles.
El selector de pedidos al armar el viaje sale ordenado por número. PENDIENTE (rama propia, después de
que mergee `cobranzas-plata`): barrido de los demás `type="date"` del ERP.

**Limpieza 01/10:** `TEST-CHOFER` y `TEST-CHOFER2` borrados por id con respaldo; stock de 67 artículos
y numeración (PRES, REV, REMX, RECIBO) devueltos; foto del 29/09 idéntica salvo actividad ajena.


### Puesta en marcha
1. HECHO 29/09/2026: el dueño verificó la preview completa, aprobó el inicio de viaje explícito
   (`viaje.iniciar`: descargar el viaje no lo abre) y dio el OK de merge de `apk-chofer` a `main`.
   Migración de cheques `20260928` aplicada por el dueño.
2. APK `dist-apks/chofer-v0.2.1.apk` (versionCode 4, misma firma): todas las correcciones de la revisión.
   Se instala encima del v0.2.0 del NuStar (`adb install -r`).
3. Checklist contra producción (abajo) con un viaje de prueba marcado `TEST-CHOFER` y foto antes/después
   (método de §17/§18). Incluye aviso BCRA posterior, volúmenes reales de los datasets y la pasada de modo
   avión (el dueño avisa cuándo mueve el interruptor).
4. Limpieza 29/09: el bug viejo del toggle del 10 % había marcado 11 pedidos del cliente e574e00b con el
   pago 78d65de0 (que en realidad se imputó a un comprobante). Se les quitó `pago_contado_10` y
   `anticipo_pago_id`; el pago y el comprobante no se tocaron.
5. 01/10/2026: tanda final en `main` (merge `c7cf303`), APK `dist-apks/chofer-v0.2.2.apk` (versionCode 5)
   instalado en el NuStar encima del v0.2.1; pasada final única superada (abajo).

### Checklist contra PRODUCCIÓN en el NuStar 65-sp (29/09–01/10/2026) — SUPERADO
Hecho el 29/09: merge `0a94f63` en `main`, deploy verificado (`/api/chofer/cuentas-bancarias` pasó de 404 a
401), `chofer-v0.2.1` instalado encima del v0.2.0 (sesión conservada, datos frescos, cola en 0). Foto de solo
lectura: `scripts/foto-chofer.cjs` (`guardar` / `comparar` / `rastros TEST-CHOFER`); foto "antes" tomada.

Volúmenes reales medidos contra producción (29/09, solo lectura, mismas consultas que los datasets):

| Dataset | Volumen real |
|---|---|
| `chofer_clientes` | 596 clientes activos, 154 KB + saldos 42 KB, 1,3 s en total |
| `chofer_articulos` | 2.019 artículos activos |
| `chofer_viajes` | 4 viajes operables del chofer del dueño (9 en toda la base, 5 sin chofer) |
| `chofer_viaje_clientes` | 15 fichas; el viaje más grande tiene 9 paradas y 13 pedidos |
| Renglones de pedido en viajes operables | 693 |

Falta medir en el equipo el tiempo real de la primera descarga.

**Resultados (29–30/09/2026, usuario chofer real del dueño, release v0.2.1).**

| Prueba | Resultado |
|---|---|
| Viaje `TEST-CHOFER` (29/09, el dueño a mano, con señal) | ✅ 9 operaciones, 9 claves, todas aplicadas 1 vez: inicio explícito, 3 devoluciones, 2 cobros (10 % contado, sobrante de $ 67,52 como ajuste, faltante de $ 3.901,81 dentro del tope), gasto, rendición. Paradas cerradas por el cobro. Plata al centavo (caja, banco, billetera). |
| Arranque en frío | ✅ 0,47–0,58 s, sin login |
| **Modo avión con el interruptor del equipo** (`TEST-CHOFER2`, 30/09): cobro parcial con "cobrar sí o sí", devolución desde el pedido, cobro local descartado, anulación de un cobro del servidor, gasto, parada no entregada con motivo, rendir | ✅ 7 operaciones en la cola; cada pantalla reflejó el cambio al instante (paradas entregadas "sin enviar", efectivo en mano) |
| Matar la app desde recientes y reabrir sin señal | ✅ el proceso murió; reabrió en frío en 0,47 s con las 7 operaciones intactas; la base no recibió nada durante el corte |
| Reconectar | ✅ las 7 entraron **1 vez, en orden FIFO, en 16 s**, con su hora de captura; base = pantalla; 0 alertas de integridad; 0 comprobantes creados |
| Anular un cobro no reabre la entrega (local y del servidor) | ✅ las dos paradas siguieron entregadas |
| Doble 10 % sobre un presupuesto ya bonificado (PRES 0001-00000018) | ✅ la pantalla no lo aplica ("ya tiene el 10% aplicado… no se aplica dos veces"); la regla del servidor, corrida en solo lectura contra ese comprobante, devuelve el rechazo 422 |
| Volúmenes reales | ✅ tabla de arriba; refresco manual < 4 s. La primera descarga no se pudo cronometrar (el viaje ya estaba en el equipo) |

**Bug de plata encontrado y corregido (30/09, preexistente, también en el chofer web):** anular un cobro del
chofer no revertía su billetera. `POST chofer/viaje/[id]/cobro` asentaba el movimiento con la referencia al
VIAJE y `cobranza_anular` revierte por la referencia al PAGO (como asienta `viajante/cobro`). Ahora se
asienta por pago (`lib/cobranzas/billetera-chofer.ts`), también el de cada cliente extra de un cobro
conjunto (antes no se asentaba y la rendición lo debitaba igual). Los cobros viejos se compensan al
anularlos (`compensarBilleteraLegada`, idempotente). Tests: `test/billetera-chofer.test.ts`.

**Trampa de campo:** si la app abre en BLANCO justo al recuperar señal después de días, es Google Play
actualizando "WebView del sistema Android" (`process is bad` en logcat): se arregla solo en 2–3 minutos.

**Pendientes de pantalla anotados:** la ficha de un cliente con DOS pedidos en el viaje (o solo con
`nombre_razon_social`) muestra "Cliente" y "Este pedido $ 0"; la hora de un cobro del servidor se ve en UTC;
la hoja suma la NC de una factura anulada (total negativo en la parada).

**Pasada final única (01/10/2026, `TEST-CHOFER3`, release v0.2.2 = merge `c7cf303`, guionada y operada por
adb; el dueño solo sacó la foto del cheque, movió el modo avión y anuló el presupuesto en el ERP).**

| Prueba | Resultado |
|---|---|
| Primera descarga del viaje (4 paradas, recién despachado) | ✅ arranque en frío 0,55 s; "✓ Viaje descargado (4 clientes)" en menos de un minuto (sello de las fichas = minuto del arranque; no se midió al segundo) |
| Remito PDF con señal (Remito X 0001-00000030) | ✅ abre en el navegador del equipo; sin señal el botón queda apagado |
| **Cobro conjunto con UN cheque real** ($ 822.550: Gioventu imputado a su PRES + Pistone a cuenta) | ✅ 2 pagos bajo una cabecera `cobranzas`, reparto al centavo, foto guardada, billetera por pago. OCR leyó banco, número, CUIT e importe; la fecha (cheque de 2016) la rechazó por fuera de rango y pidió cargarla a mano |
| **Aviso BCRA posterior** | ✅ llegó solo a los ~5 s ("se puede aceptar — situación 1 / normal", con el titular) y quedó hasta "Visto" |
| Ciclo cheque anulado → recargado | ✅ anulados los dos pagos desde la ficha de cada cliente (cheques `ANULADO`, billetera revertida, paradas siguen entregadas); el MISMO cheque se cargó de nuevo sin chocar con la unicidad |
| **Cobro rechazado por regla de negocio** (sin señal: cobro a Aman imputado al PRES 0001-00000017 y otro detrás a Di Luca; el dueño anuló el PRES en el ERP; volvió la señal) | ✅ el de Aman quedó **Rechazado** con "el comprobante 0001-00000017 está anulado — no se puede cobrar"; el de Di Luca entró igual; al descartar el rechazado la parada de Aman volvió a pendiente |
| Integridad | ✅ 8 operaciones, 8 claves, 0 alertas de integridad, 0 comprobantes creados por la app |
| Limpieza por id (`limpiar-test3.mjs`, con respaldo) | ✅ 0 rastros de `TEST-CHOFER`; billetera 7.842.112,43, caja del fondo 1.216.110, numeración PRES 16 / REV 14 / REMX 29, stock y pedidos como antes del viaje |

**Bug de plata encontrado en la pasada (PREEXISTENTE, en la base — NO corregido: es de la sesión de
cobranzas).** `cobranza_anular` v6, paso 1b, al anular un pago anula TODA bonificación "Bonificación
contado" viva imputada a los comprobantes de ese pago, sin mirar qué pago la generó. Caso real: el PRES
0001-00000015 tenía el 10 % de un pago confirmado del 28/09 (REV 0001-00000014, $ 26.093,09); hoy se le
imputó y se anuló OTRO cobro (sin 10 %) y la anulación se llevó puesta esa REV: saldo 10.491,36 →
36.584,45, contra-asiento en el libro. Si la bonificación es una NC con CAE, devuelve
`bonificaciones_fiscales_pendientes` y le pide una ND a la oficina por un descuento que no había que
tocar. Corrección: revertir solo las bonificaciones nacidas del pago que se anula. La limpieza restauró
el caso (REV viva, imputación confirmada, saldo 10.491,36).

**Observaciones menores de la pasada (para el primer batch):**
- Al sincronizar un cobro conjunto, durante 2–10 s la hoja muestra lo cobrado DUPLICADO ("1 sin enviar" +
  el pago del servidor): el parche de réplica llega antes de que la operación salga de la cola. Se
  corrige solo; es de pantalla, no de datos.
- La cabecera `cobranzas` queda `pendiente` con su total aunque todos sus pagos estén anulados.
- El buscador de "Agregar cliente" muestra el "debe" de `chofer_clientes`, que no se refresca tras un
  cobro o una anulación (mostró 10.491,36 con el saldo real en 36.584,45).
- Un rechazo por regla de negocio se reintentó 3 veces antes de quedar "Rechazado" (debería ser
  definitivo al primer intento).
- Un cliente agregado al cobro conjunto NO cierra su parada (decisión); queda en "Visitados · falta
  cerrar la parada".

- [x] Login del chofer real; descarga del viaje despachado; "✓ Viaje descargado" con todas las paradas.
- [x] Modo avión con el interruptor del equipo: cobro parcial, devolución, gasto, anular cobro (local y del servidor), cerrar paradas, rendir. Matar la app desde recientes y reabrir: nada perdido ni duplicado.
- [x] Reconectar: todo aplicado 1 vez; `pagos_clientes`, `devoluciones`, `viajes_gastos`, `viajes_paradas`, `rendiciones` iguales a lo que muestra la app; efectivo en mano = `efectivo_declarado`.
- [x] Cheque real con foto: OCR en segundo plano, **aviso BCRA posterior** (llega como aviso hasta "Visto").
- [x] Cobro rechazado por regla de negocio (comprobante anulado en el ERP mientras el equipo estaba sin señal): queda rechazado, no traba lo de atrás.
- [x] Remito PDF con señal. (La frescura ámbar tras 1 h se vio el 01/10 al abrir con datos de 2 h.)
- [x] Limpieza por id. La foto final no es idéntica solo por actividad ajena del 01/10 (importación de
  62 comprobantes históricos a las 13:39, 2 pedidos y 2 viajes nuevos).

### v0.3.0 (21/10/2026): cuentas corrientes, 10 % del 07/10, devoluciones a valor, dos cajitas

Lo que el servidor ya tenía desde el 16–20/10 (fuente única del saldo, `en_cobro`, un cheque = un papel,
cheques en verificación, O10) entra con solo compilar. Lo que cambió en la app y en los dos lectores del
servidor que son del chofer (`lib/viajes/cliente-viaje.ts`, `lib/viajes/hoja-ruta.ts`):

- **10 % contado con la regla del 07/10.** `cargarCuentaCobro` manda `nc_contado` por comprobante
  (`bonificacionPendientePorComprobante`, la misma función que usa el ERP al cobrar): 10 % del TOTAL,
  una sola vez; 0 si ya lo tiene o no bonifica. La app (`ncContadoDe`, `datos/cuenta-cobro.ts`) lo
  descuenta en cuanto el comprobante está seleccionado, **también en un pago parcial** (presupuesto
  $ 100 con contado: NC $ 10, se entregan $ 20 de los $ 30 seleccionados). Réplica vieja sin
  `nc_contado`: regla anterior (solo si se salda completo), que es lo que esas APK mostraban.
- **Devoluciones por su valor.** La ficha, el selector del cobro y el "Neto a cobrar" usan
  `valor_cobro` (regla única `valorDevolucion`: −10 % si la factura fue contado); el bruto queda como
  dato. Una devolución cargada en el equipo viaja con `valor_estimado` (misma función, `@gm/vendedor`,
  con `bonificado_contado` de los comprados) y el overlay descuenta ese valor en la parada y en la ficha.
- **El cobro que el servidor ya tiene no se cuenta dos veces.** En la pasada del 01/10 lo cobrado se vio
  duplicado 2–10 s: la hoja se refrescaba con el pago del servidor mientras la operación seguía en la
  cola. Ahora la hoja, la ficha y la billetera traen `idempotency_key` de cada pago y el overlay saltea
  la operación cuyas claves (la propia y las derivadas de los clientes agregados, `claveDelCliente`)
  ya están en la réplica (`yaEnReplica`).
- **"Debe" del buscador de "Agregar cliente".** Tras un cobro o una anulación, el parche de réplica
  incluye las filas de `chofer_clientes` de los clientes tocados (`porIds` del dataset): el saldo
  proyectado se actualiza al instante.
- **Billetera en dos cajitas** (cuentas corrientes etapa 3): "💵 Plata del viaje" (como antes: efectivo,
  fondos, gastos, cheques como cantidad) y "👤 Tu cuenta" (`cuenta_personal.a_favor`: diferencias de
  rendición, mercadería retirada, pagos). Sin cuenta vinculada muestra el saldo de rendiciones de siempre
  y avisa. El chofer no tiene comisiones ni retiro.
- **Formatos §20**: `MontoInput` en el importe del gasto y en el efectivo de la rendición (lo último que
  quedaba con `inputMode` crudo).
- **Rendir**: si el viaje tiene devoluciones, la hoja avisa que quedan esperando depósito y que la NC la
  emite oficina (desde el 16/10 confirmar la rendición ya no las aprueba).
- Verificado sin tocar: un cheque compartido se cuenta UNA vez en la hoja, la billetera y el overlay
  (`cheques_cantidad` por medio físico). El sufijo " (2)" que `repartirMetodos` pone a las piezas lo quita
  el servidor al vincularlas al papel único; en el equipo solo se ve en el detalle del pago sin enviar.
- "Un rechazo de negocio reintentó 3 veces" (observación del 01/10): no era de la app. El 422 es
  definitivo al primer intento (`ErrorHttp.reintentable`); los 3 intentos fueron de la señal entrando y
  saliendo al apagar el modo avión. Sin cambio.
- Tests: `packages/core/test/chofer-030.test.ts` (10 % del 07/10, valor de devolución, dedup por clave en
  hoja/ficha/billetera, cobro conjunto). El mock (`mock-chofer.mjs`) manda los campos nuevos.

**Pasada guionada en el NuStar (21/10/2026, `TEST-CHOFER4`, v0.3.0 contra producción, merge `246e87f`;
todo con presupuestos, sin facturas; operada por adb, el dueño solo sacó la foto del cheque).**

| Prueba | Resultado |
|---|---|
| Descarga del viaje (3 paradas) | ✅ Arranque en frío 0,47 s, viaje descargado al minuto. **Trampa del WebView otra vez**: Google Play lo actualizó (153 → 155) entre la instalación y la pasada y la app abrió en BLANCO ("process is bad"); se arregló reiniciando el equipo (§17 3b). |
| Cobro parcial con 10 % sobre un presupuesto nuevo (Aman, PRES 0001-00000019 de $ 41.203,20) | ✅ Seleccionados $ 20.000 → NC estimada $ 4.120,32 (10 % del total) → entregó $ 15.879,68; el pago viajó con `[10% CONTADO]` e imputó $ 15.879,68. Parada cerrada por el cobro. |
| Devolución a valor (Gioventu, mercadería del PRES 0001-00000015 con 10 % hecho) | ✅ Bruto $ 14.794,08 → "+$ 13.314,67 · bruto 14.794,08 · con el 10 % contado de la factura"; "Neto a cobrar" bajó exactamente eso. |
| `en_cobro` del servidor (cobro pendiente de $ 5.000 cargado en el ERP sobre el PRES 15) | ✅ El selector mostró el candado con $ 5.000 y dejó cobrar solo $ 5.491,36. (Texto a corregir: dice "en un cobro sin enviar" aunque sea de la oficina/vendedor.) |
| Cobro conjunto con UN cheque real ($ 310.000: Pistone principal a cuenta + Gioventu agregado con su PRES) | ✅ OCR leyó banco, número, fechas, CUIT e importe. En la base: 2 pagos bajo una cabecera, **UNA fila en `cheques` por $ 310.000 `EN_VERIFICACION`** compartida por los dos detalles; aviso BCRA a los 5 s. |
| Sin duplicado al sincronizar | ✅ Ni el cobro de Aman ni el conjunto se vieron dos veces en la hoja, la ficha ni la billetera. |
| Billetera | ✅ "💵 Plata del viaje" $ 65.879,68 con "1 cheque en mano · $ 310.000"; "👤 Tu cuenta" con la cuenta personal real del chofer (Debés $ 122.000 por retiros). |
| Rendir | ✅ La hoja avisa que las devoluciones ($ 13.314,67) quedan esperando depósito. (No se confirmó la rendición.) |
| Integridad y limpieza | ✅ 5 operaciones, 5 claves, 0 alertas; limpieza por id con respaldo (`limpiar-test4.mjs`): 0 rastros, billetera, caja del fondo, stock, numeración PRES 18 / REMX 31 y pedidos como antes. |

**Incidente durante la pasada (sin explicación todavía):** con la cámara abierta esperando la foto del
cheque (~8 min), la app volvió sola a la pantalla de inicio y se perdió TODO lo cargado en "Registrar
cobro" (selección, cliente agregado). El log ya había rotado y no se pudo ver si Android mató el proceso
por memoria o si fue un toque. Riesgo real en la calle: el chofer arma el cobro, saca la foto y vuelve a
una pantalla vacía. Correctivo propuesto: **borrador del cobro** (igual que `borrador-devolucion.ts`),
guardado en el equipo mientras se arma y restaurado al volver.

**Análisis de uso con los ojos del chofer (pedido del dueño, 21/10/2026):**
1. **La lista del cobro arranca con los pedidos viejos.** En Aman hay que pasar 20 pedidos "sin facturar
   (anticipo)" de mayo en adelante para llegar al de HOY (001640, abajo de todo). El chofer está en la puerta
   con el cliente: lo de este viaje tiene que ir PRIMERO y expandido; lo anterior, plegado en "Debe de antes
   (N pedidos · $ X)".
2. **"Debe de antes —" esconde un saldo a favor.** Gioventu tenía −$ 9.631,50 (devoluciones viejas en proceso
   más el cobro reservado) y la tarjeta mostraba "—" con un "Total a cobrar" menor que "Este viaje" sin
   explicar por qué. Mostrar "A favor $ 9.631,50" y, en la ficha, de dónde sale (devoluciones pendientes,
   cobros sin confirmar).
3. **"Saldo y Devoluciones" de la ficha no muestra lo que explica el saldo**: ni el cobro de $ 5.000 en
   verificación ni las devoluciones de viajes anteriores. El chofer no puede reconciliar el número de arriba.
4. **La devolución no muestra su valor antes de registrarla.** "Total devolución $ 14.794,08" y recién en la
   ficha aparece $ 13.314,67. El chofer le dice un número al cliente y después ve otro: mostrar el valor con
   el 10 % en la pantalla de devolución.
5. **El botón físico "atrás" con el teclado cerrado pregunta "¿Descartar?"** en el cobro y la devolución
   (bien), pero cuando el teclado se acaba de cerrar solo (elegir un artículo), el mismo "atrás" ya abre el
   descarte: sorprende. Que el primer "atrás" después de un cierre automático del teclado no cuente.
6. **Sobrante grande sin confirmación.** Un cheque de $ 310.000 contra $ 5.491,36 seleccionados dejó
   $ 304.508,64 a cuenta de Pistone sin preguntar (hasta $ X preguntaba "ajuste o a cuenta"). Confirmar
   siempre: "$ 304.508,64 quedan a cuenta de PISTONE".
7. **Inicio lleno de viajes de prueba viejos** ("PRUEBA 1 06/12/2026", "BAHIA 28/05" pendientes de
   rendición) y "$ 7.424.630 camino a oficina" en la billetera: son restos de pruebas, pero en producción
   un viaje pendiente de rendición de hace meses debería aparecer como alerta, no como lista.
8. Menores: el texto del candado ("en un cobro sin enviar") para cobros de oficina; el buscador de
   "Agregar cliente" muestra la cuenta ENTERA del agregado (misma lista larga del punto 1); en la hoja de
   rendición "Cheques que entregás: 1 cheque" sin el importe.

**Respuesta del dueño (21/10):** no tocó el equipo → Android mató la app con la cámara abierta. Puntos 1, 2
("$0" en vez de guiones), 3, 5, 6, 7 y 8 aprobados; 4: la devolución vale el PRECIO FINAL (descuentos,
impuestos, percepciones), que es lo que ya calcula `valorDevolucion`; lo que faltaba era mostrarlo en la
pantalla. El importe de los cheques en la rendición NO va ("1 cheque" alcanza; nadie suma 25 cheques).

### v0.3.1 (21/10/2026): lo que pidió el dueño después de mirar la pasada con ojos de chofer

- **Borrador del cobro** (`datos/borrador-cobro.ts`, localStorage por viaje+cliente): selección, clientes
  agregados y medios de pago se guardan en cada cambio y se restauran al volver a entrar (aviso "Se
  recuperó el cobro que estabas cargando"). Se borra al registrar o al descartar; vence a las 12 h. Las
  fotos que no llegaron al bucket se pierden con el proceso: la fila vuelve con sus datos y "sacala de
  nuevo". Motivo: Android mató la app con la cámara abierta (pasada del 21/10).
- **Lo de este viaje primero** en el selector del cobro (`SelectorCuenta` + `separarPorViaje`): el pedido
  de la parada arriba y abierto; el resto plegado en "Debe de antes · N grupos · $ saldo" (se abre solo si
  tiene algo seleccionado). También para el cliente agregado. Cerrar a mano un pedido del viaje guarda
  `expandido = "-"`.
- **Sin guiones**: la tarjeta de la parada muestra "$ 0,00" o "A favor $ X" (verde); la ficha lo mismo en
  "Saldo anterior".
- **La ficha explica el saldo**: "Saldo y Devoluciones" lista los cobros sin confirmar que no son de este
  viaje (oficina / vendedor / otro viaje) y las devoluciones en proceso de viajes anteriores, con su valor.
  Campos nuevos de `cargarClienteViaje`: `cobros_sin_confirmar`, `otras_devoluciones` (opcionales en la
  réplica: las APK viejas no los tienen).
- **La devolución muestra lo que vale** antes de registrar: "Vale para el cliente $ X · bruto $ Y · precio
  final de la factura (con el 10 % contado)". El aviso y la etiqueta de la cola usan ese valor.
- **"Atrás" después de elegir un resultado** (el teclado se acaba de cerrar solo) no abre el descarte
  durante 0,9 s (`useBloqueoSalida` con `ignorarHasta`; cobro y devolución).
- **El sobrante se confirma siempre**: también cuando no hay nada imputado (antes $ 304.508,64 quedaron a
  cuenta sin preguntar). El botón dice "Dejar $ X a cuenta de <cliente>".
- **Inicio**: alerta ámbar con los viajes en rendición de hace más de una semana ("avisá a oficina"); la
  lista sigue abajo.
- El candado del selector dice "en otro cobro sin confirmar" (vale para oficina, vendedor y lo local).
- Tests: `packages/core/test/chofer-031.test.ts`. Verificado contra el mock en el navegador (selector,
  ficha, borrador restaurado tras recargar).

### v0.3.3 (26/10/2026): pendientes de la prueba integral de salida (C1–C6)

Detalle y casos en `docs/PENDIENTES-APPS-SALIDA.md` §3. Tests: `packages/core/test/chofer-salida.test.ts`.

- **Entrega bloqueada (C1, #23)**: `entrega_bloqueada` de la hoja; el overlay la deriva sin señal con
  `cobroCumple` (`@gm/cobro`) sumando el 10 %/ajuste del cobro local (`descuento_estimado` en el payload
  de `viaje.cobrar` → `descuentos_cobro`) y bajando `minimo_exigido` con lo devuelto sin enviar. Un cobro
  que no cubre lo exigido **no cierra** una parada bloqueada (`cierreDeParadaPorCobro({ bloqueada })`).
  La hoja de resultado solo ofrece "No entregué" con `TEXTO_ENTREGA_BLOQUEADA`.
- **Tope de devolución (C2, #25)**: `devolvible` en `chofer_viaje_clientes` (opcional: réplica vieja =
  sin tope en el equipo, lo frena el servidor) + lo cargado sin enviar → `datos/devolucion-tope.ts`.
  Ficha, selector y lista muestran los renglones (`RenglonesDevolucion` en `ui.tsx`).
- **Contado con devoluciones (C3, #26)**: devolución sin NC contra un comprobante bonificado en el cobro
  → su 10 % baja en el 10 % de lo devuelto (`devueltoSinNcPorComprobante`). Usa `aplica_10` y
  `devoluciones_detalle.comprobante_venta_id` de la ficha.
- **Un solo texto (C4, #24)**, **sin "−$0,00" (C5, #3, `formatResta`)**, gastos aprobados/rechazados y
  "Camión" (#43, `nombreGasto`).
- **Transferencias aparte (C6, #35)**: fuera de la rendición; la billetera las lista desde la réplica del
  viaje (`transferenciasDelViaje` en el overlay) porque la billetera del servidor ya no las trae.
- Mock: parada 5 bloqueada **y** con cobro exigido (el servidor solo bloquea si hay algo exigido),
  `devolvible`, tope 409, transferencia en pago aparte `pendiente`, origen exacto en `precio-historico`.
  Verificado en el navegador: bloqueo, tope ("podés devolver hasta 2" → "ya se devolvieron 2 de 2"),
  renglones en la ficha, "Gastos $0,00".

### v0.3.5 (27/10/2026): C7 — anular el cobro de una parada bloqueada (R4 del servidor, 2e441b3)

- El handler `viaje.cobro_anular` (`lib/mobile/outbox/chofer.ts`) devuelve `parada_reabierta` + `mensaje`
  del DELETE; la app los muestra con `AvisosAnulacion` (`ui.tsx`; inicio, viaje y ficha) hasta "Entendido".
- Sin señal, el overlay aplica la misma regla (`efectoAnulacionEnParada` de `@gm/cobro`): con el viaje en
  curso, la parada bloqueada que sin ese cobro no cubre lo exigido vuelve a **pendiente** y queda
  bloqueada otra vez. Un cobro local descartado en esa parada ya no conserva el cierre (`cierreAConservar`).
  La ficha avisa en el momento.
- 422 `PARADA_BLOQUEADA_ENTREGADA` (viaje terminado) = rechazo definitivo de la cola (`Rechazos`), sin reintento.
- Tests en `chofer-salida.test.ts` (C7). Mock: `viaje.cobro_anular` reabre / rechaza igual que el servidor.
  Verificado en el navegador: cobro que cumple → entregada → anular sin señal → pendiente y bloqueada →
  vuelve la señal → aviso del servidor.

### v0.3.6 (27/10/2026): C8 — presupuesto: lo devuelto de más va como "sistema viejo"

- `devolvible` trae `presupuesto` (PRES que no es el respaldo 0002-00000001; `devolvibleDe`). Réplica vieja:
  decide el origen del renglón (`fiscal: false` y no el respaldo).
- `datos/devolucion-tope.ts`: `frena(t)` (factura sí, presupuesto no), `excedenteSistemaViejo`, `textoExcedente`.
  En presupuesto la pantalla no recorta ni bloquea: muestra "Presupuesto: se vendieron N" y "🕰 Lo que pasa de
  lo comprado (N) va como sistema viejo: lo revisa la oficina". El servidor manda ese excedente al respaldo
  (`repartirExcedenteAlRespaldo`). En FACTURA el tope de C2 sigue igual.
- Tests C8 en `chofer-salida.test.ts`. Mock: la parada 6 va con PRES 0001-00000022 y el tope del mock no
  frena presupuestos. Verificado en el navegador: 5 devueltas de 2 vendidas → aviso (3) → registrada sin rechazo.

### Probar sin backend
`cd mobile && node scripts/mock-chofer.mjs` (3997) → `apps/chofer/.env.development.local` con
`VITE_API_BASE=http://localhost:3997` → `npm run dev:chofer` → http://localhost:5173 (cualquier
email, contraseña "x"). Fixture sintético: un viaje despachado con 6 paradas (una con "no entregar
sin cobrar", dos con "cobrar sí o sí", una sin facturar), un cobro previo del servidor, 40 clientes,
300 artículos. Atajos: `/__mock/red?on=0|1`, `/__mock/estado`, `/__mock/bcra?modo=`,
`/__mock/ocr?modo=`, `/__mock/rechazar-cobros?on=1`, `/__mock/anular-cobro?id=`, `/__mock/reset`.
En el navegador el indicador dice "En línea" aunque el mock corte la red (Capacitor Network no
existe ahí): las operaciones igual quedan en cola y salen al restaurarla.

---

## 20. Formatos, CUIT y códigos — reglas para las 3 apps (14/10/2026)

> Reglas del dueño. Valen igual en el ERP web, vendedor, chofer y depósito. Detalle
> completo en `docs/FORMATOS.md`. **Ya están en `main`** (merge 07c2752) y las
> migraciones de base están aplicadas; lo que falta en el celular es **solo la APK**.

### Formatos (fecha, moneda, CUIT)

| Dato | Lo que ve y escribe el usuario | Lo que viaja / se guarda |
|---|---|---|
| Fecha | `09/10/2026`, hora argentina (GMT-3). Nunca mm/dd | `AAAA-MM-DD` (date) o ISO con zona (timestamptz) |
| Moneda | `$1.000,32` ("1.500" = mil quinientos, "1,5" = uno y medio) | number |
| CUIT | `20-12345678-9` | `20-12345678-9`; solo dígitos al mandarlo a ARCA/BCRA (`cuitDigitos`) |

- Única fuente: `lib/formato/index.ts`, en las apps `import { … } from "@gm/formato"`
  (alias en `vite.app.ts`, `tsconfig.base.json` y `vitest.config.ts`). Pruebas:
  `packages/core/test/formato.test.ts`.
- Mostrar: `fecha` / `fechaHora` / `fechaCorta` / `hora`, `moneda` / `numero` / `porcentaje`,
  `formatCuit`. "Hoy" = `hoyISO()` (nunca `toISOString().slice(0,10)`: después de las 21 h da mañana).
- Escribir: `MontoInput` (usa `parseMonto`), `FechaInput` (usa `parseFecha`), `CuitInput`
  (máscara + `errorCuit`), todos en `ui.tsx` de cada app. **Prohibido** `<input type="number">`
  (el WebView toma "1.500" como 1,5) y `<input type="date">`.
- Control automático: `scripts/check-formatos.mjs` corre dentro de `npm run typecheck:movil`.
  Falla ante cualquier `type="number"`, `toLocaleString`, `toFixed` en pantalla, `parseFloat`,
  "hoy" en UTC, etc. Uso legítimo (formato de máquina): comentario `// formato-ok: <motivo>`.

### CUIT: reglas de negocio

1. **Siempre se guarda `xx-xxxxxxxx-x`.** Hay un trigger en la base (`trg_normalizar_cuit`)
   en todas las columnas de CUIT, pero la app igual manda `normalizarCuit(x)`.
2. **Sin CUIT es válido.** Vacío o `00-00000000-0` (se usaba para eso) = "no tiene CUIT" y
   se guarda `null`. Esos clientes/proveedores operan SOLO con comprobantes no fiscales
   (presupuesto, reversa, débitos no fiscales). El CUIT se exige únicamente para
   comprobantes con CAE (FA/FB/NC/ND). **No** pedir CUIT obligatorio en un alta salvo que
   el flujo vaya a facturar (ej. venta a cliente nuevo con factura: `faltanDatos`).
3. **CUIT inválido se bloquea.** `errorCuit(x)`: 11 dígitos y dígito verificador (resto 1 → 9,
   regla única de `lib/formato`). Mostrar el mensaje y no dejar guardar.
4. **CUIT repetido es VÁLIDO, pero se AVISA y se dice cuál es el otro.** Distintos clientes
   pueden compartir CUIT (sucursales, mismo dueño con dos negocios).
   - App vendedor (`ClienteNuevo.tsx`): compara con `mismoCuit` contra la cartera replicada
     y abre la hoja "Mismo CUIT que otro cliente" con **Crear igual** / **Ver la ficha**
     (en venta a cliente nuevo: **Pasar el pedido a ese cliente** / **Crear igual**).
   - Servidor: `POST /api/vendedor/clientes` YA NO rechaza con 409; crea el cliente y
     devuelve `mismo_cuit` + `aviso`. `GET /api/clientes/mismo-cuit?cuit=&excluir=` busca
     en TODOS los clientes (también los de otros viajantes) — usarlo cuando haya señal.
   - Sin señal solo se puede comparar contra la cartera del viajante.
5. **Comparar CUIT siempre con `mismoCuit` / `cuitDigitos`**, nunca string contra string
   ("20123456789" y "20-12345678-9" son el mismo).
6. **Compatibilidad con APKs viejas** (`lib/mobile/outbox/vendedor.ts`): un `cliente.crear`
   con CUIT inválido se crea SIN CUIT (no se pierde el cliente ni se traba la cola); un
   `cliente.editar` con CUIT inválido aplica el resto de los cambios y rechaza solo el CUIT.
   No sacar esto mientras haya equipos con versiones anteriores a la que incluya §20.
7. Cheques: el CUIT del librador también va con `CuitInput` (prop `sinError` para no
   duplicar los avisos de BCRA) y se guarda con `normalizarCuit`.

### Códigos de cliente / proveedor / SKU: nunca se repiten

- Índices únicos en la base (`uq_clientes_codigo`, `uq_proveedores_codigo`; el SKU ya era único).
- **Alta de cliente desde la app/web del vendedor: el código lo asigna el SERVIDOR** con el
  primer número libre desde 1 (ocupados 1,2,3,5,8 → 4, después 6, 7…). La app NO pide ni
  inventa código; un cliente recién creado offline no tiene código hasta sincronizar.
  Si la app alguna vez muestra el código, tomarlo de la réplica después del sync.
- Un código de un registro dado de baja sigue ocupado.
- Trigger `trg_codigo_unico`: si un alta llega sin código, la base asigna el primer libre
  (con lock para altas simultáneas). Lógica en `lib/codigos.ts` y `GET /api/codigos`.

### Artículos dados de baja (20/10/2026)

- Las réplicas traen **solo artículos activos** (snapshot filtrado; en el delta, uno dado de baja llega como borrado). Ninguna app debe ofrecer, buscar ni matchear un artículo dado de baja.
- Reactivar un artículo es **solo** desde `/articulos`, el depósito web y la **app Depósito** (op `articulo.reactivar`, §17 "Artículo dado de baja"). Siempre por `cambiarEstadoArticulos` (`lib/articulos/estado.ts`), que registra usuario y origen en `articulos_estado_historial`. No hacer `update({ activo })` directo.
- El matching del servidor (importación de pedidos, listas de precios, proveedores, búsqueda por IA) ya excluye los dados de baja: no hace falta nada en las APK de vendedor y chofer.

### Pendiente en los celulares

- **Vendedor: HECHO** en v0.3.1 (14/10/2026, instalada en el NuStar). **Depósito: HECHO** en v0.3.0
  (20/10). **Chofer: HECHO** en v0.3.0 (21/10): ya usaba `MontoInput` / `FechaInput` / `CuitInput` en
  cobros, cheques y devoluciones; faltaban el importe del gasto y el efectivo de la rendición. El aviso
  de CUIT repetido no aplica (el chofer no da de alta clientes). Hasta que cada equipo tenga su APK sigue
  con los formatos viejos; no se traba: el servidor acepta lo que mandan (ver punto 6).
- En la app vendedor, varios montos se confirman al salir del campo (`MontoInput`), no con
  cada tecla: los totales en vivo se actualizan al dejar el campo.

### Trampa del entorno (worktrees)

Si `mobile/node_modules` de un worktree es un junction a `gmv2-nuevo/mobile/node_modules`,
`@gm/core` resuelve al código de **gmv2-nuevo** (otra rama) y el typecheck/vitest de `mobile/`
dan resultados falsos. Armar una carpeta real con junctions a cada paquete y `@gm/*`
apuntando al propio worktree (quitar el junction con `cmd /c rmdir`, nunca borrado recursivo).

## 21. Saldo del cliente: fuente única (16/10/2026)

Regla del dueño: el saldo de un cliente sale de UN solo lugar, y todas las pantallas
(ERP, app vendedor, app chofer, tablero, Playroom, Jarvis) muestran lo mismo.

- Servidor: `lib/cuenta-corriente/saldo.ts` (`getSaldosClientes` / `getSaldosCliente`).
  - **Real**: el libro mayor, solo lo confirmado.
  - **Proyectado**: real − cobros sin verificar (con su NC 10 % y ajuste) − **devoluciones
    en proceso** (pendiente/confirmado, sin NC todavía), por su valor de `valorarDevoluciones`.
    Cada devolución descuenta una sola vez, se haya usado en un cobro o no.
  - **Vendedor y chofer leen el proyectado como número principal** (lista de clientes,
    filtro "con deuda", encabezado del pedido, viajes, estadísticas, cobro conjunto); el real
    va chico al lado cuando difiere.
- Parada de viaje: `saldoDeParada`, una sola fórmula para la hoja de ruta, `/api/chofer/viaje/[id]`
  y la ficha del cliente en el viaje (antes la ficha contaba dos veces el pedido facturado).
  - saldo_anterior = proyectado SIN los cobros/devoluciones de este viaje − saldo de los
    comprobantes del viaje.
  - total_a_cobrar = saldo_anterior + lo del viaje − lo devuelto en el viaje.
- Overlay sin señal (mismas reglas que el servidor):
  - vendedor: una devolución sin enviar baja el proyectado (lista y ficha); un cobro anulado
    sin enviar lo vuelve a subir por su monto.
  - chofer: una devolución sin enviar baja el total a cobrar de la parada.
- Deuda por antigüedad: `v_aging_clientes` = `cc_deuda_antiguedad_base()` (migración
  `20261016_cc_fuente_unica.sql`). Reparte el saldo del libro sobre los débitos más nuevos;
  su total es siempre igual al libro.
