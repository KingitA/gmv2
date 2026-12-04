# Módulo de Inversiones — plan técnico

Rama `inversiones` (desde main 236a23b3), 04/12/2026. Migración `supabase/migrations/20261204a_inversiones.sql` (SIN aplicar).

## 1. Lo que ya existía y se reutiliza

| Pieza existente | Cómo se usa |
|---|---|
| `cuentas_inversion` (B4b, jul/2026): 5 "cajas Bolsa" (ON, Acciones, CEDEARs, FCI, Cauciones) con saldo en `saldos_financieros` (tipo `INVERSION`) y movimientos en `kardex_contable` | Se **amplía** (columnas nuevas, `es_cartera`) en vez de crear otra tabla de cuentas. Las 4 carteras nuevas (Valiant, Daniel, Fabián, MercadoPago) son filas de esta tabla. Las 5 viejas quedan como estaban (`es_cartera = false`), sin tocar sus saldos. |
| `kardex_registrar` (fondos `INVERSION ↔ BANCO`) | El retiro de una cartera hacia un banco se registra con `kardex_registrar` como `TRANSFERENCIA_INTERNA` (origen `INVERSION`, destino `BANCO`): no es ingreso ni ganancia. |
| Conciliación bancaria (`banco_extractos_movimientos`, `extracto_matchear`) | **No se modifica.** Al acreditarse el retiro, la conciliación existente empareja el crédito del banco con ese kardex (monto exacto, misma cuenta) como con cualquier transferencia interna. Si el crédito ya estaba leído, se elige en el módulo y se le pasa el `kardex_id` igual que hace la conciliación. |
| Clasificación de movimientos bancarios (`concepto_id = 'rendimientos'`, migración 20261127b) | Los rendimientos de MercadoPago se **leen** de ahí (solo lectura). Nada de cobranzas ni transferencias de clientes: solo el concepto `rendimientos`. |
| Lectura de capturas con Gemini (`lib/bancos/lectura-ia.ts`, `conRespaldoGemini`) | Mismo patrón (schema estricto, temperatura 0, "solo transcribí") con un prompt de carteras. Sin proveedores nuevos de IA. |
| `lib/formato` | Fechas/montos/CUIT según docs/FORMATOS.md. `parseMonto` sobre todo lo que devuelve la IA. |
| Jarvis (`lib/jarvis/herramientas.ts`) | Herramienta `inversiones` de solo lectura: las cuentas se hacen en `lib/inversiones` (determinístico) y Jarvis solo explica. |
| Permisos (`lib/auth.ts`) | Permiso nuevo `inversiones: ["admin"]`, como Finanzas. |
| Storage privado | Bucket nuevo `inversiones` (privado), igual que `apks`. |

## 2. Modelo de datos (prefijo `inv_`)

- **`cuentas_inversion`** (ampliada): `es_cartera`, `titular`, `custodio`, `propietario_economico`, `es_propia` (si suma al patrimonio de la distribuidora), `metodo_actualizacion` (captura / manual / banco), `responsable_id`, `cuenta_bancaria_id` (MercadoPago: su saldo ya está en Bancos → no se suma dos veces), `descripcion`, `archivada_at`, `version` (control de concurrencia).
- **`inv_instrumentos`**: catálogo único. Ticker, nombre, tipo (ACCION, CEDEAR, BONO, LETRA, ON, FCI, CAUCION, MONEDA, ETF, OTRO), ajuste (CER, TASA_FIJA, TASA_VARIABLE, DUAL, DOLAR_LINKED, HARD_DOLLAR, TAMAR…), emisor, sector, país, moneda de denominación, moneda y **factor de cotización** (precio por cada 1 / 100 / 1.000 nominales), vencimiento, cupón, plazo de liquidación configurado, último precio (valor, moneda, fecha, fuente). Las monedas (`$`, `US$`) son instrumentos tipo MONEDA: así la liquidez de cada cartera es una posición más.
- **`inv_posiciones`**: posición actual por cuenta × instrumento (cantidad, costo conocido en $ y US$, precio y valuación actual, de cuándo es la cantidad y de cuándo el precio, cerrada sí/no). Siempre derivada de snapshots + movimientos; nunca se borra.
- **`inv_movimientos`**: todo cambio de tenencia o de plata. Tipos: POSICION_INICIAL, COMPRA, VENTA, SUSCRIPCION, RESCATE, INGRESO_INFERIDO, EGRESO_INFERIDO, AJUSTE, INTERES, DIVIDENDO, AMORTIZACION, RENDIMIENTO, GASTO, COMISION, APORTE, RETIRO, TRANSFERENCIA_ENTRADA, TRANSFERENCIA_SALIDA. Estados: confirmado, inferido, pendiente (de clasificar), anulado. Quién y cuándo (creó, clasificó, anuló). `idem_key` único (no se duplica al reintentar).
- **`inv_snapshots` + `inv_snapshot_items`**: fotografía de una cartera a una fecha (cantidades, precios, importes, %, costo y resultado **informados por el bróker**, TC, liquidez, alcance completa/parcial, fuente, importación). Inmutables; se anulan con motivo (auditable), nunca se borran.
- **`inv_importaciones`**: cada lectura (archivos en el bucket con SHA-256, lectura cruda de la IA, lo que corrigió el usuario, advertencias, estado). Únicos: `(cuenta, sha256 de archivo)` y `(cuenta, hash de contenido)` confirmados.
- **`inv_precios`**: historial de precios por instrumento/fecha/fuente (captura, manual, API futura). Nunca se inventan precios entre fechas.
- **`inv_tipos_cambio`**: TC por fecha y fuente (el que informa el bróker, MEP manual…).
- **`inv_transferencias`**: retiro de una cartera → banco (o a otra cartera): pendiente de acreditación → acreditada (kardex + movimiento del banco) → anulada.
- **`inv_flujos`**: vencimientos, cupones y amortizaciones conocidos por instrumento (cargados o confirmados por una persona).
- **`inv_alertas_config`**: umbrales configurables (concentración por emisor, días sin actualizar, variación, días a vencimiento).
- **`inv_auditoria`**: trigger sobre todas las tablas del módulo (antes/después, quién, cuándo).

Escrituras: **una sola función** `inv_aplicar(p jsonb)` (SECURITY DEFINER, solo `service_role`) recibe lo que calculó el motor y lo escribe en una transacción, verificando `version` de la cuenta (concurrencia) e idempotencia. RLS habilitado sin políticas para `authenticated`: se lee y escribe solo por las rutas del módulo con permiso `inversiones`.

## 3. Motor determinístico (`lib/inversiones/motor.ts`, sin IA, con pruebas)

1. **Normalización de la lectura**: montos argentinos (`parseMonto`), **factor de cotización inferido** comparando cantidad × precio / {1, 100, 1.000} contra el importe informado (bonos y ON a precio por 100 VN; FCI por cuotaparte). Si ninguno cierra, se avisa y se usa el importe informado.
2. **Validaciones**: suma de renglones vs subtotal de cada categoría, suma de subtotales vs total, cantidad × precio vs importe, renglones sin ticker, moneda dudosa, tickers repetidos. Cada aviso con nivel (error / advertencia / info).
3. **Comparación** con la última posición: sin cambio de cantidad (solo precio) · aumento · disminución · nuevo · no aparece. "No aparece" cierra la posición **solo si la importación es de la cartera completa**; en una parcial se mantiene sin tocar.
4. **Movimientos**: los aumentos/disminuciones/nuevos/cerrados generan movimientos **inferidos pendientes de clasificar**, sin precio de ejecución, fecha exacta, comisiones ni resultado (no se inventan). Se puede registrar el precio de compra si se conoce (por defecto, el de la captura como **referencia**, marcado así).
5. **Primera importación** = posición inicial (no compras). El costo que informa el bróker se guarda como referencia, no como operaciones.
6. **Captura vieja** (fecha anterior a la última valuación): se guarda como snapshot histórico; no cambia posiciones actuales ni genera movimientos.
7. **Costo**: **precio promedio ponderado** por cuenta × instrumento. Venta/rescate confirmado con precio → resultado realizado = neto cobrado − costo promedio × cantidad. Egreso inferido → baja el costo proporcional, sin resultado (queda "no calculable" hasta clasificarlo con precio). Amortización: devolución de capital, baja el costo; no es ganancia.
8. **Rentabilidad**: separando aportes/retiros/transferencias de la variación de mercado. TWR por Dietz modificado entre valuaciones consecutivas; XIRR con los flujos externos y la valuación final. Si no hay 2 valuaciones o falta TC, se muestra "no disponible" con el motivo. Resultado en US$ con el TC **de cada fecha** (si falta, no se calcula). Ajustado por inflación: no disponible hasta tener la serie de IPC (no se inventa).

## 4. Pantallas

`/finanzas` → la tarjeta **Bolsa** pasa a **Inversiones**: patrimonio (propio), equivalente US$, resultado calculable, variación vs la valuación anterior, última actualización y aviso si está vieja. Las otras tarjetas no cambian.

`/finanzas/inversiones` (pestañas): **Resumen** (indicadores + evolución $/US$ + distribución por tipo, cuenta, activo, emisor y moneda) · **Cuentas** (tarjetas por cartera con "Actualizar cartera": pegar con Ctrl+V, arrastrar, varios archivos) · **Activos** (tabla consolidada con buscar, ordenar, agrupar, columnas, cerradas, exportar CSV) · **Movimientos** (pendientes de clasificar arriba) · **Rendimientos** (MercadoPago y cobrados) · **Liquidez y vencimientos** · **Historial** (cartera a una fecha, comparar dos fechas, anular una importación) · **Configuración** (cuentas, instrumentos, alertas). Ficha del activo en `/finanzas/inversiones/activo/[id]`. Análisis con IA: Jarvis (herramienta `inversiones`), desde el chat de siempre.

## 5. Orden de trabajo

| Fase | Contenido | Estado |
|---|---|---|
| 1 | Análisis + datos + estructura | Hecho (esta rama) |
| 2 | Cuentas, instrumentos, posiciones, movimientos manuales | Hecho |
| 3 | Importación con IA, validación, comparación | Hecho |
| 4 | Snapshots, historial, rentabilidad, dashboard | Hecho |
| 5 | MercadoPago, retiros a bancos con la conciliación existente | Hecho (retiro + acreditación por kardex; rendimientos leídos del banco) |
| 6 | Liquidez, vencimientos, alertas, Jarvis | Hecho (alertas calculadas al consultar; Jarvis solo lectura) |
| 7 | Pruebas integrales con datos reales, ajustes | Falta aplicar la migración y probar con Juan |

## 6. Inteligencia de mercado (pedido 25–39) — etapa siguiente

Requiere decisiones de Juan antes de programar (servicios pagos, presupuesto de IA, licencias de datos):

- **Capa de proveedores** (`lib/inversiones/mercado/proveedores/*`): interfaz `ProveedorCotizaciones { cotizaciones(tickers), historico(ticker, desde, hasta) }`. Candidatos a evaluar: BCRA (TC y variables, gratis, sin clave), CAFCI (cuotapartes de FCI), BYMA Market Data (pago/licencia), IOL API (requiere cuenta comitente en IOL), Alpha Vantage (CEDEAR subyacentes; plan gratis 25 consultas/día), SEC EDGAR (balances de EE.UU., gratis), Gemini con Google Search (noticias; ya pagamos Gemini). Valiant: no tiene API pública conocida → capturas.
- Las cotizaciones externas van a `inv_precios` con su fuente y **nunca** cambian cantidades ni generan movimientos (pedido 37).
- Agentes (mercado, noticias, fundamental, macro, estratega) como **herramientas y vigías nuevos de Jarvis** (`lib/jarvis/vigias-*`), con el cron existente; hipótesis y recomendaciones en tablas inmutables con versión de metodología; seguimiento a 7/30/90/180/365 días; cartera virtual.
- Antes de arrancar, Juan tiene que definir: presupuesto mensual de IA para el agente, si se contrata algún proveedor pago, y los límites de la política de inversión (concentración, liquidez mínima, instrumentos autorizados).
