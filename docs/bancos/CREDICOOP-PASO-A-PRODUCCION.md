# Credicoop: el día que lleguen las credenciales de producción

Estado al 14/12/2026: evidencias APROBADAS por el banco con todos los permisos que usa el sistema (cuentas,
transferenciasConFirma, echeqConFirma, beneficiarioEcheq, vepConFirma). Falta solo el formulario 8040A firmado.

## Qué manda el banco
- Por mail, cifrado: el **client_id** y el certificado / clave de producción.
- Por teléfono (Seguridad Informática, al celular del punto 21): la clave para descifrarlo.
- Hay que pedirles, si no viene en el mail: la **URL de producción** y el **realm** (en homologación
  son `https://homoapibccl.bancocredicoop.coop` y `homologacion`). El **número de adherente** es nuestro y ya lo tenemos: no se lo pedimos al banco.

## Qué hago yo (Juan solo me pasa lo que llegó)
1. Generar o descifrar la clave privada. **Nunca** al repositorio ni a la base: solo a Vercel.
2. Cargar en Vercel → gmv2 → Production (reemplazan las de homologación):
   - `CREDICOOP_URL` = URL de producción
   - `CREDICOOP_REALM` = realm de producción
   - `CREDICOOP_CLIENT_ID`
   - `CREDICOOP_CLAVE_PRIVADA` (PEM en base64)
   - `CREDICOOP_NUMERO_ADHERENTE`
   - `CREDICOOP_FIRMANTES` si el banco pide proponer firmantes (`DNI:xxxxxxxx`)
   - Que **no** exista `CREDICOOP_SIMULADOR`.
3. Redeploy y confirmar Production Ready (`vercel ls`).
4. En la Caja, **Actualizar bancos**: Credicoop tiene que decir ambiente "produccion" y traer
   cuentas y movimientos reales.

## Prueba del día (con plata chica)
1. Leer cuentas y movimientos: el saldo tiene que coincidir con el home banking.
2. Una transferencia de $1 a una cuenta propia (otro banco nuestro), mandada a firma.
   Juan firma en Banca Internet Empresa y el sistema la ve "firmada".
3. Un e-cheq chico a un proveedor real que lo espere, mandado a firma. Si no hay ninguno, solo
   la consulta de la lista de e-cheq.
4. Traer VEP de ARCA desde el Panel: aparecen en el calendario. Pagar uno solo si es real y vence.

## Notas
- El reloj: el JWT sale con 30 s hacia atrás (en homologación el banco rechazaba con "Token was
  issued in the future").
- En homologación la fecha del banco es fija (30/11/2026): las transferencias con fecha de hoy
  daban "La fecha de pago no es valida". En producción no pasa.
- La clave de prueba del cliente 20100794889 ya no sirve (el banco la cambió); la del 30710229240 sí.
