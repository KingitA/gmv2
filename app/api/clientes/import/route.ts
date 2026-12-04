import { NextRequest, NextResponse } from "next/server"
import * as XLSX from "xlsx"
import { createAdminClient } from "@/lib/supabase/admin"
import { requireAuth } from '@/lib/auth'
import { normalizarCondicionIva } from "@/lib/clientes/normalizar"
import { cuitDigitos, errorCuit, normalizarCuit, parseMonto } from "@/lib/formato"

export async function POST(req: NextRequest) {
    const auth = await requireAuth()
    if (auth.error) return auth.error
    try {
        const formData = await req.formData()
        const file = formData.get("file") as File | null

        if (!file) {
            return NextResponse.json({ error: "No se proporcionó un archivo." }, { status: 400 })
        }

        const arrayBuffer = await file.arrayBuffer()
        const buffer = Buffer.from(arrayBuffer)
        const wb = XLSX.read(buffer, { type: "buffer" })
        const sheetName = wb.SheetNames[0]
        const ws = wb.Sheets[sheetName]

        // Read the rows. The first row is headers, second row is the instructions. We should skip row 2 if it's the instruction.
        // Instead of using header: 1, we can get an array of arrays.
        const rawData = XLSX.utils.sheet_to_json(ws, { header: 1 }) as any[][]

        if (rawData.length < 2) {
            return NextResponse.json({ error: "El archivo parece estar vacío o no tiene el formato correcto." }, { status: 400 })
        }

        const headers = rawData[0] as string[]

        // We expect at least one identifier column
        const hasName = headers.includes("nombre_razon_social") || headers.includes("nombre") || headers.includes("razon_social")
        const hasCode = headers.includes("codigo_cliente")
        const hasCuit = headers.includes("cuit")
        if (!hasName && !hasCode && !hasCuit) {
            return NextResponse.json({ error: "Falta columna clave: 'codigo_cliente', 'cuit', 'nombre' o 'nombre_razon_social'." }, { status: 400 })
        }

        // La plantilla que descarga el sistema trae una 2da fila con instrucciones
        // (ej: "Obligatorio", "Opcional...", "SI o NO") que NO son datos y hay que saltear.
        // Pero si el usuario sube un Excel propio sin esa fila, NO debemos saltearnos el
        // primer cliente. Detectamos si la 2da fila es de instrucciones; si no, es un dato.
        const secondRow = (rawData[1] || []) as any[]
        const secondRowText = secondRow.map(c => String(c ?? "")).join(" ")
        const esFilaInstrucciones = /Obligatorio|Opcional|SI o NO|Ej:|\|/i.test(secondRowText)
        const dataStartIndex = esFilaInstrucciones ? 2 : 1

        const rows = rawData.slice(dataStartIndex)
        const procesadosBase = []
        // Filas que no se importan (ej. CUIT inválido): se informan en vez de guardar basura
        const errores: { fila: number; error: string }[] = []

        // Pre-cargar vendedores si la columna es por nombre (no UUID)
        let vendedorMap: Record<string, string> = {} // nombre normalizado → id
        const hasVendedorNombre = headers.includes("vendedor") && !headers.includes("vendedor_id")
        if (hasVendedorNombre) {
            const supabasePreload = createAdminClient()
            const { data: vendedores } = await supabasePreload.from("vendedores_info").select("usuario_id, nombre")
            if (vendedores) {
                for (const v of vendedores) {
                    if (v.nombre && v.usuario_id) {
                        vendedorMap[v.nombre.toUpperCase().trim()] = v.usuario_id
                    }
                }
            }
            // También buscar en tabla vendedores por si acaso
            const { data: vendedoresOld } = await supabasePreload.from("vendedores").select("id, nombre")
            if (vendedoresOld) {
                for (const v of vendedoresOld) {
                    if (v.nombre && v.id) {
                        vendedorMap[v.nombre.toUpperCase().trim()] = v.id
                    }
                }
            }
        }

        // Pre-cargar localidades para resolver texto → localidad_id
        let localidadMap: Record<string, { id: string; provincia: string }> = {}
        if (headers.includes("localidad")) {
            const supabasePreload = createAdminClient()
            const { data: localidades } = await supabasePreload.from("localidades").select("id, nombre, provincia")
            if (localidades) {
                for (const l of localidades) {
                    if (l.nombre) {
                        localidadMap[l.nombre.toUpperCase().trim()] = { id: l.id, provincia: l.provincia || '' }
                    }
                }
            }
        }

        for (let i = 0; i < rows.length; i++) {
            const row = rows[i]
            const filaExcel = dataStartIndex + i + 1 // número de fila tal como se ve en Excel
            if (!row || row.length === 0) continue

            const val = (idx: number) => {
                if (idx === -1) return null
                return row[idx] !== undefined && row[idx] !== null && String(row[idx]).trim() !== "" ? String(row[idx]).trim() : null
            }

            const getHeaderVal = (headerName: string) => val(headers.indexOf(headerName))

            // Debe tener al menos uno de los tres identificadores
            const codigo_cliente = getHeaderVal("codigo_cliente")
            const cuitCrudo = getHeaderVal("cuit")
            // Aceptar "nombre_razon_social", "nombre" o "razon_social" como columna de nombre
            const nombre = getHeaderVal("nombre_razon_social") || getHeaderVal("nombre") || getHeaderVal("razon_social")

            if (!codigo_cliente && !cuitCrudo && !nombre) {
                continue
            }

            const errCuit = errorCuit(cuitCrudo)
            if (errCuit) {
                errores.push({ fila: filaExcel, error: `${nombre ?? codigo_cliente ?? ""} — CUIT "${cuitCrudo}": ${errCuit}` })
                continue
            }
            const cuit = normalizarCuit(cuitCrudo)

            const parseBool = (valStr: string | null) => {
                if (!valStr) return false
                return valStr.toUpperCase() === "SI" || valStr.toUpperCase() === "SÍ" || valStr === "1" || valStr.toUpperCase() === "TRUE"
            }

            const parseFloatSafe = (valStr: string | null) => {
                if (!valStr) return 0
                return parseMonto(valStr) ?? 0
            }

            const puntaje = parseFloatSafe(getHeaderVal("puntaje")) || 0
            let nivel_puntaje = "Regular"
            if (puntaje >= 80) nivel_puntaje = "Premium"
            else if (puntaje < 40) nivel_puntaje = "Riesgo"

            const clienteData: any = {
                codigo_cliente,
                cuit,
            }
            // Llenar AMBOS campos de nombre en la DB si tenemos el dato
            if (nombre) {
                clienteData.nombre_razon_social = nombre
                clienteData.nombre = nombre
            }

            if (headers.includes("direccion")) clienteData.direccion = getHeaderVal("direccion")
            if (headers.includes("provincia")) clienteData.provincia = getHeaderVal("provincia")
            if (headers.includes("telefono")) clienteData.telefono = getHeaderVal("telefono")
            if (headers.includes("mail")) clienteData.mail = getHeaderVal("mail")
            if (headers.includes("condicion_iva")) clienteData.condicion_iva = normalizarCondicionIva(getHeaderVal("condicion_iva"))
            if (headers.includes("metodo_facturacion")) clienteData.metodo_facturacion = getHeaderVal("metodo_facturacion")
            if (headers.includes("condicion_pago")) clienteData.condicion_pago = getHeaderVal("condicion_pago")
            if (headers.includes("tipo_canal")) clienteData.tipo_canal = getHeaderVal("tipo_canal")
            if (headers.includes("nro_iibb")) clienteData.nro_iibb = getHeaderVal("nro_iibb")
            if (headers.includes("exento_iibb")) clienteData.exento_iibb = parseBool(getHeaderVal("exento_iibb"))
            if (headers.includes("exento_iva")) clienteData.exento_iva = parseBool(getHeaderVal("exento_iva"))
            if (headers.includes("percepcion_iibb")) clienteData.percepcion_iibb = parseFloatSafe(getHeaderVal("percepcion_iibb"))
            // Vendedor: aceptar "vendedor" (nombre) o "vendedor_id" (UUID)
            if (headers.includes("vendedor_id")) {
                const vid = getHeaderVal("vendedor_id")
                if (vid) clienteData.vendedor_id = vid
            } else if (headers.includes("vendedor")) {
                const vendedorNombre = getHeaderVal("vendedor")
                if (vendedorNombre) {
                    const normalizado = vendedorNombre.toUpperCase().trim()
                    // Buscar exacto
                    let vendedorId = vendedorMap[normalizado]
                    // Si no, buscar parcial (primer apellido)
                    if (!vendedorId) {
                        const primerPalabra = normalizado.split(" ")[0]
                        if (primerPalabra.length >= 3) {
                            const match = Object.entries(vendedorMap).find(([k]) => k.includes(primerPalabra))
                            if (match) vendedorId = match[1]
                        }
                    }
                    if (vendedorId) clienteData.vendedor_id = vendedorId
                }
            }
            if (headers.includes("localidad")) {
                const locText = getHeaderVal("localidad")
                if (locText) {
                    clienteData.localidad = locText
                    // Resolve to localidad_id
                    const normalized = locText.toUpperCase().trim()
                    const locMatch = localidadMap[normalized]
                    if (locMatch) {
                        clienteData.localidad_id = locMatch.id
                        if (!clienteData.provincia && locMatch.provincia) {
                            clienteData.provincia = locMatch.provincia
                        }
                    } else {
                        // Try partial match (e.g. "CORONEL PRINGLES" vs "PRINGLES")
                        const partialMatch = Object.entries(localidadMap).find(([k]) =>
                            k.includes(normalized) || normalized.includes(k)
                        )
                        if (partialMatch) {
                            clienteData.localidad_id = partialMatch[1].id
                            if (!clienteData.provincia && partialMatch[1].provincia) {
                                clienteData.provincia = partialMatch[1].provincia
                            }
                        }
                    }
                }
            }
            if (headers.includes("localidad_id")) clienteData.localidad_id = getHeaderVal("localidad_id")
            if (headers.includes("observaciones")) clienteData.observaciones = getHeaderVal("observaciones")
            if (headers.includes("dias_credito")) clienteData.dias_credito = getHeaderVal("dias_credito") ? parseInt(getHeaderVal("dias_credito")!) : null
            if (headers.includes("limite_credito")) clienteData.limite_credito = parseFloatSafe(getHeaderVal("limite_credito")) || null
            if (headers.includes("zona")) clienteData.zona = getHeaderVal("zona")
            if (headers.includes("condicion_entrega")) clienteData.condicion_entrega = getHeaderVal("condicion_entrega")
            if (headers.includes("puntaje")) {
                clienteData.puntaje = puntaje
                clienteData.nivel_puntaje = nivel_puntaje
            }

            procesadosBase.push(clienteData)
        }

        if (procesadosBase.length === 0) {
            return NextResponse.json({
                error: errores.length
                    ? `No se encontraron clientes válidos para importar. ${errores.map(e => `Fila ${e.fila}: ${e.error}`).join(" · ")}`
                    : "No se encontraron clientes válidos para importar.",
                errores,
            }, { status: 400 })
        }

        const supabase = createAdminClient()

        // Obtener clientes existentes para comparar
        // Usamos búsquedas separadas para evitar problemas con caracteres especiales en nombres
        const codigos = procesadosBase.map(c => c.codigo_cliente).filter(Boolean)
        const cuits = procesadosBase.map(c => c.cuit).filter(Boolean)

        let existingClientes: any[] = []

        // Buscar por codigo_cliente (seguro, son números/strings simples)
        if (codigos.length > 0) {
            const { data } = await supabase
                .from("clientes")
                .select("*")
                .in("codigo_cliente", codigos)
            if (data) existingClientes.push(...data)
        }

        // Buscar por CUIT: el Excel ya viene normalizado (XX-XXXXXXXX-X); se busca
        // también la versión en dígitos por si quedó algún dato viejo sin guiones.
        if (cuits.length > 0) {
            const existingIds = new Set(existingClientes.map(c => c.id))
            const { data } = await supabase
                .from("clientes")
                .select("*")
                .in("cuit", [...cuits, ...cuits.map((c: string) => cuitDigitos(c))])
            if (data) {
                for (const c of data) {
                    if (!existingIds.has(c.id)) existingClientes.push(c)
                }
            }
        }

        const fetchError = null // Errores se manejan individualmente arriba

        const existingMap = new Map()
        if (existingClientes) {
            existingClientes.forEach(c => {
                if (c.codigo_cliente) existingMap.set(`cod_${c.codigo_cliente}`, c)
                if (cuitDigitos(c.cuit)) existingMap.set(`cuit_${cuitDigitos(c.cuit)}`, c)
                if (c.nombre_razon_social) existingMap.set(`nombre_${c.nombre_razon_social}`, c)
            })
        }

        const toInsert: any[] = []
        const toUpdate: any[] = []

        for (const cliente of procesadosBase) {
            let existing = null
            if (cliente.codigo_cliente && existingMap.has(`cod_${cliente.codigo_cliente}`)) {
                existing = existingMap.get(`cod_${cliente.codigo_cliente}`)
            } else if (cliente.cuit && existingMap.has(`cuit_${cuitDigitos(cliente.cuit)}`)) {
                existing = existingMap.get(`cuit_${cuitDigitos(cliente.cuit)}`)
            } else if (cliente.nombre_razon_social && existingMap.has(`nombre_${cliente.nombre_razon_social}`)) {
                existing = existingMap.get(`nombre_${cliente.nombre_razon_social}`)
            }

            if (existing) {
                // ACTUALIZACIÓN PARCIAL: partimos del cliente existente y SOLO sobrescribimos
                // los campos que realmente vienen con valor en el Excel. Así, si el archivo
                // trae únicamente codigo_cliente + percepcion_iibb, no borramos CUIT, mail,
                // dirección, ni ninguna otra columna ya cargada.
                const updateData = { ...existing }
                for (const [campo, valor] of Object.entries(cliente)) {
                    if (valor !== null && valor !== undefined) {
                        updateData[campo] = valor
                    }
                }
                if (!updateData.nombre && updateData.nombre_razon_social) {
                    updateData.nombre = updateData.nombre_razon_social
                }
                toUpdate.push({ ...updateData, actualizado_por: auth.user?.id ?? null, actualizado_at: new Date().toISOString() })
            } else {
                // Nuevo cliente: Aplicamos defaults
                if (!cliente.nombre_razon_social && !cliente.nombre) {
                    // require nombre
                    continue
                }
                const nombreFinal = cliente.nombre_razon_social || cliente.nombre
                const newCliente = {
                    ...cliente,
                    nombre: nombreFinal,
                    nombre_razon_social: nombreFinal,
                    condicion_iva: cliente.condicion_iva || "Consumidor Final",
                    // Sin dato = vacío (Juan 13/11/2026): antes se grababa "Factura" sin que nadie lo eligiera
                    metodo_facturacion: cliente.metodo_facturacion || null,
                    // Sin dato = vacío (Juan: "No hay valor = vacío"); la base traduce el texto a condición + forma
                    condicion_pago: cliente.condicion_pago || null,
                    tipo_canal: cliente.tipo_canal || "Minorista",
                    exento_iibb: cliente.exento_iibb || false,
                    exento_iva: cliente.exento_iva || false,
                    percepcion_iibb: cliente.percepcion_iibb || 0,
                    puntaje: cliente.puntaje || 0,
                    nivel_puntaje: cliente.nivel_puntaje || "Regular",
                    activo: true,
                    condicion_entrega: "entregamos_nosotros"
                }
                toInsert.push({ ...newCliente, actualizado_por: auth.user?.id ?? null, actualizado_at: new Date().toISOString() })
            }
        }

        let totalProcesados = 0

        if (toInsert.length > 0) {
            const { error: insertError } = await supabase.from("clientes").insert(toInsert)
            if (insertError) {
                console.error("[Import Clientes Insert ERROR]", insertError)
                return NextResponse.json({ error: `Error insertando: ${insertError.message}` }, { status: 500 })
            }
            totalProcesados += toInsert.length
        }

        if (toUpdate.length > 0) {
            const { error: updateError } = await supabase.from("clientes").upsert(toUpdate, { onConflict: "id" })
            if (updateError) {
                console.error("[Import Clientes Update ERROR]", updateError)
                return NextResponse.json({ error: `Error actualizando: ${updateError.message}` }, { status: 500 })
            }
            totalProcesados += toUpdate.length
        }

        return NextResponse.json({ success: true, count: totalProcesados, inserted: toInsert.length, updated: toUpdate.length, errores })

    } catch (error: any) {
        console.error("[Import Clientes Exception]", error)
        return NextResponse.json({ error: "Error procesando el archivo de importación. " + error.message }, { status: 500 })
    }
}
