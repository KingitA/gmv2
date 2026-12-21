"use server"

import { GoogleGenerativeAI } from "@google/generative-ai"
import { GEMINI_MODEL, GEMINI_MODEL_FALLBACK } from "@/lib/ai/gemini-model"
import Anthropic from "@anthropic-ai/sdk"
import { MODELO_CLAUDE, ESFUERZO_SIMPLE, seNego, textoDeRespuesta } from "@/lib/ai/modelos-claude"
import { searchProductsByVector } from "./embeddings"
import { createAdminClient } from "@/lib/supabase/admin"
import { sanitizarOr } from "@/lib/search/hybrid"
import { parseMonto } from "@/lib/formato"
import { hojasVisibles } from "@/lib/xlsx/hojas-visibles"
import { ajustarAFraccion } from "@/lib/pedidos/fraccion-minima"
import { leerPedidoMegasur } from "@/lib/pedidos/leer-pedido-megasur"

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY || "" })

const apiKey = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || process.env.NEXT_PUBLIC_GEMINI_API_KEY || ""
const genAI = new GoogleGenerativeAI(apiKey)

const sleepMs = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function withGeminiRetry<T>(fn: () => Promise<T>, maxRetries = 3): Promise<T> {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            return await fn()
        } catch (e: any) {
            const msg = e?.message || ""
            const isRetriable = msg.includes("429") || e?.status === 429
                || msg.includes("503") || e?.status === 503
                || msg.includes("SERVICE UNAVAILABLE") || msg.includes("UNAVAILABLE")
            if (isRetriable && attempt < maxRetries) {
                const waitMs = (attempt + 1) * 6000 // 6s, 12s, 18s
                console.warn(`[Gemini] error transitorio (${e?.status || "503/429"}), reintentando en ${waitMs / 1000}s (intento ${attempt + 1}/${maxRetries})...`)
                await sleepMs(waitMs)
                continue
            }
            throw e
        }
    }
    throw new Error("withGeminiRetry: no debería llegar aquí")
}

export type ParsedItem = {
    originalText: string
    quantity: number
    matchedProduct?: any
    confidence: "HIGH" | "MEDIUM" | "LOW"
    /** Cantidad tal cual vino en el archivo / mail, antes de la fracción mínima (Juan 04/12/2026) */
    cantidadLeida?: number
    /** Fracción del artículo cuando subió la cantidad (cantidadLeida → quantity) */
    fraccionAplicada?: number
    /** Pedido en bultos: unidades escritas a mano en la revisión (lib/pedidos/bultos-importacion.ts) */
    unidadesAMano?: number | null
}

export type ParseResult = {
    candidateCustomer: string | null
    candidateCustomerData?: { id: string; razon_social: string } | null
    items: ParsedItem[]
    totalDetected: number
    needsReview: number
    rawAnalysis?: any // For debugging
    errors?: string[]
}

/**
 * Server Action for manual file uploads from the UI
 */
export async function parseOrderFile(formData: FormData): Promise<ParseResult> {
    const files = formData.getAll("file") as File[]
    if (!files || files.length === 0) {
        throw new Error("No files uploaded")
    }

    const aggregatedItems: ParsedItem[] = []
    const errors: string[] = []
    let detectedCustomer: string | null = null
    let totalDetected = 0
    let needsReview = 0

    console.log(`Processing ${files.length} uploaded files...`)

    for (const file of files) {
        try {
            const bytes = await file.arrayBuffer()
            const buffer = Buffer.from(bytes)
            const mimeType = file.type || "image/jpeg"
            const fileName = file.name || "upload.jpg"

            // EML files: parse as text and route through processOrderText
            const isEml = fileName.toLowerCase().endsWith(".eml") || mimeType === "message/rfc822"
            if (isEml) {
                const emlText = buffer.toString("utf-8")
                const extractedText = extractEmlText(emlText)
                const result = await processOrderText(extractedText)
                aggregatedItems.push(...result.items)
                if (result.candidateCustomer && !detectedCustomer) {
                    detectedCustomer = result.candidateCustomer
                }
                totalDetected += result.totalDetected
                needsReview += result.needsReview
                continue
            }

            const result = await processOrder(buffer, fileName, mimeType)

            aggregatedItems.push(...result.items)
            if (result.candidateCustomer && !detectedCustomer) {
                detectedCustomer = result.candidateCustomer
            }
            totalDetected += result.totalDetected
            needsReview += result.needsReview
            // p. ej. "LECTURA INCOMPLETA" de un Excel largo: se muestra, no se pierde en silencio
            if (result.errors?.length) errors.push(...result.errors.map((e) => `${file.name}: ${e}`))
        } catch (error: any) {
            console.error(`Error processing file ${file.name}:`, error)
            errors.push(`${file.name}: ${error.message || "Error desconocido"}`)
        }
    }

    if (aggregatedItems.length === 0 && errors.length > 0) {
        return { candidateCustomer: null, items: [], totalDetected: 0, needsReview: 0, errors }
    }

    return {
        candidateCustomer: detectedCustomer,
        items: aggregatedItems,
        totalDetected,
        needsReview,
        errors: errors.length > 0 ? errors : undefined
    }
}

/**
 * Core processing logic that can be used by both UI and Webhooks
 */
export async function processOrder(buffer: Buffer, fileName: string, mimeType: string): Promise<ParseResult> {
    // Determine if it's XLSX specifically (case-insensitive filename check)
    const fileNameLower = fileName.toLowerCase()
    const isXlsx = mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
        fileNameLower.endsWith(".xlsx") || fileNameLower.endsWith(".xls")

    if (isXlsx) {
        try {
            // ── Claude-based XLSX deep analysis ──────────────
            const { analyzeXlsxOrder } = await import("@/lib/ai/claude-xlsx-analyzer")

            console.log(`[processOrder] 🧠 Sending XLSX to Claude for deep analysis: ${fileName}`)
            const xlsxAnalysis = await analyzeXlsxOrder(buffer, fileName)

            if (!xlsxAnalysis.items || xlsxAnalysis.items.length === 0) {
                throw new Error("No se detectaron artículos en el archivo. Verifica que las cantidades estén en formato numérico.")
            }

            console.log(`[processOrder] ✅ Claude extracted ${xlsxAnalysis.items.length} items, customer: ${xlsxAnalysis.customer || 'none'}`)

            // Also try to detect customer from header cells (backup for Claude)
            const xlsx = await import("xlsx")
            const workbook = xlsx.read(buffer, { type: "buffer" })
            let headerCustomer: string | null = null

            for (const sheetName of hojasVisibles(workbook)) { // las hojas ocultas no se importan
                if (headerCustomer) break
                const worksheet = workbook.Sheets[sheetName]
                const rows = xlsx.utils.sheet_to_json(worksheet, { header: 1, defval: "" }) as any[][]
                for (let r = 0; r < Math.min(rows.length, 10); r++) {
                    const row = rows[r]
                    if (!row) continue
                    for (let c = 0; c < Math.min(row.length, 6); c++) {
                        const rawCell = String(row[c] || "").trim().toUpperCase()
                        const normalizedCell = rawCell.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
                        if (normalizedCell === "CLIENTE" || normalizedCell === "CLIENTE:" || normalizedCell === "CLIENTE -") {
                            let cust = String(row[c + 1] || "").trim()
                            if (!cust && c + 2 < row.length) cust = String(row[c + 2] || "").trim()
                            if (!cust && c + 3 < row.length) cust = String(row[c + 3] || "").trim()
                            if (cust) {
                                headerCustomer = cust.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/:/g, '').replace(/\s+/g, ' ').toLowerCase()
                                break
                            }
                        }
                    }
                    if (headerCustomer) break
                }
            }

            const finalParsedData = {
                customer: xlsxAnalysis.customer || null,
                headerCustomer: headerCustomer,
                items: xlsxAnalysis.items.map(item => ({
                    description: item.description,
                    quantity: item.quantity,
                    code: item.code,
                    brand: item.brand,
                    color: item.color,
                }))
            }

            console.log("Total items extracted via Claude:", finalParsedData.items.length)
            console.log("Detected Customer:", finalParsedData.customer || headerCustomer || "None")

            const resultado = await processMatches(finalParsedData)
            if (xlsxAnalysis.aviso_incompleto) resultado.errors = [...(resultado.errors || []), xlsxAnalysis.aviso_incompleto]
            return resultado

        } catch (xlsxErr: any) {
            console.error("Error parsing/processing XLSX:", xlsxErr)
            throw new Error(xlsxErr.message || "Error al procesar el archivo Excel")
        }
    }

    // 2a. PDF con capa de texto → SIN visión. Un modelo "leyendo" 80 códigos de
    // 6 dígitos a ojo inventa dígitos y corre cantidades de fila (17/09/2026:
    // 001018 → 000017, 336909 → 332489). Si el PDF tiene texto:
    //   - tabla "código cantidad" → parseo determinístico (cero IA);
    //   - otro texto → IA de TEXTO (caracteres exactos, no píxeles).
    // Solo un PDF escaneado (sin texto) sigue yendo a visión.
    const isPdf = mimeType.includes("pdf") || fileNameLower.endsWith(".pdf")
    if (isPdf) {
        const { extraerTextoPdf, parsearTablaCodigoCantidad } = await import("@/lib/import/pdf-texto")
        const textoPdf = await extraerTextoPdf(buffer)
        if (textoPdf) {
            const tabla = parsearTablaCodigoCantidad(textoPdf)
            if (tabla) {
                console.log(`[processOrder] PDF "${fileName}": tabla código/cantidad parseada sin IA — ${tabla.length} renglones`)
                return await processMatches({
                    customer: null,
                    items: tabla.map(t => ({ description: null, quantity: t.quantity, code: t.code, brand: null, color: null })),
                })
            }
            if (textoPdf.length >= 150) {
                console.log(`[processOrder] PDF "${fileName}": texto extraído (${textoPdf.length} chars) → IA de texto`)
                return await processOrderText(textoPdf)
            }
        }
        console.log(`[processOrder] PDF "${fileName}": sin capa de texto → visión`)
    }

    // 2. Processing Images/PDFs
    const base64Data = buffer.toString("base64")
    // 16k tokens de salida: un PDF de ~80 renglones ya superaba los 4k y el JSON
    // llegaba cortado ("el pedido es demasiado grande"). Además el prompt pide
    // JSON compacto (sin campos null) para que cada renglón cueste menos.
    const generationConfig = {
        maxOutputTokens: 16384,
        temperature: 0.1,
        responseMimeType: "application/json",
    }
    let model = genAI.getGenerativeModel({ model: GEMINI_MODEL, generationConfig })

    const prompt = `
    Analyze this order image/document.
    Your task is to extract items where the CUSTOMER HAS REQUESTED A QUANTITY.

    STRICT RULES:
    1. Only extract items where there is an EXPLICIT REQUESTED QUANTITY (e.g., hand-written or typed in a quantity column).
    2. IGNORE "Bulto", "Units per Box", or "Pack Size" information. 
    3. If there is a number like 12 or 120, check if it's the requested amount or just the packaging size. 
    4. Try to detect the customer name (e.g. next to "cliente:" or at the top of the page). If you cannot find a clear name, set "customer" to null.
    5. Return ONLY a JSON list of items found and the customer name.
    6. Be COMPACT: omit any field whose value would be null or empty (only "quantity" is mandatory; include "code" and/or "description" when present). Do not add whitespace or line breaks. Never skip items: a list of 100 lines must return 100 items.

    JSON Structure:
    {
      "customer": "Name of the single customer found, or null",
      "items": [
        { "description": "...", "quantity": 12, "code": "...", "brand": "...", "color": "..." }
      ]
    }
    `
    console.log("Sending non-XLSX file to Gemini...")
    let result;
    try {
        result = await withGeminiRetry(() => model.generateContent([
            prompt,
            { inlineData: { data: base64Data, mimeType: mimeType } },
        ]))
    } catch (e: any) {
        // Google retira modelos sin aviso (404 "no longer available"): un solo
        // fallback al alias estable, no una cadena de nombres muertos.
        console.warn(`Gemini ${GEMINI_MODEL} failed for non-XLSX, trying ${GEMINI_MODEL_FALLBACK}...`, e.message)
        model = genAI.getGenerativeModel({ model: GEMINI_MODEL_FALLBACK, generationConfig })
        result = await withGeminiRetry(() => model.generateContent([
            prompt,
            { inlineData: { data: base64Data, mimeType: mimeType } },
        ]))
    }

    const response = await result.response
    const text = response.text()

    // Respuesta cortada por el tope de tokens: NO se acepta un pedido a medias.
    // (tryParseJson "arregla" un JSON truncado y antes podía entrar un pedido
    // incompleto sin ningún aviso.)
    const finishReason = response.candidates?.[0]?.finishReason
    if (finishReason === "MAX_TOKENS") {
        console.error(`Gemini cortó la respuesta (MAX_TOKENS) para ${fileName}; largo: ${text.length}`)
        throw new Error("El pedido es demasiado grande: la lectura se cortó antes del final. Dividí el archivo en dos partes y subilas por separado.")
    }

    const parsedData = tryParseJson(text)

    if (!parsedData) {
        console.error("Failed to parse Gemini JSON for non-XLSX. Raw text sample:", text.substring(0, 500))
        throw new Error("No se pudo interpretar la respuesta de la IA para este archivo. Probá de nuevo o subilo en partes.")
    }

    console.log("Gemini Extracted:", parsedData)
    return await processMatches(parsedData)
}

/**
 * Process order from plain text (e.g., body of an email or WhatsApp message)
 * Uses Claude Haiku instead of Gemini to avoid rate limit issues.
 */
export async function processOrderText(text: string): Promise<ParseResult> {
    // Mails de la tienda web "[Megasur] Nuevo pedido": se leen tal cual, SIN IA (Juan 04/12/2026)
    const web = leerPedidoMegasur(text)
    if (web) {
        console.log(`[processOrderText] pedido web #${web.numero}: ${web.items.length} renglones leídos sin IA`)
        return await processMatches({
            customer: web.customer,
            items: web.items.map((i) => ({ code: i.code, description: i.description, quantity: i.quantity })),
        })
    }
    const prompt = `Analyze this message content to extract ALL requested items and quantities.
The message might be an email, a WhatsApp chat, or an order message.

STRICT RULES:
1. Extract EVERY SINGLE LINE that has a quantity + product description. Do NOT skip any item.
2. Each line is typically formatted as: "<quantity> <product description>" (e.g., "12 colgate clasico x70", "1 caja trapo gris eco max").
3. IGNORE "Bulto", "Units per Box", or "Pack Size" information.
4. Try to detect the customer name. Common patterns:
   - "Pedido <customer_name>:" in the subject or body
   - "Cliente: <name>"
   - If you cannot find a clear name, set "customer" to null.
5. Return ALL items found. It is CRITICAL to not miss any item.
6. If the message has a subject line like "Asunto: Pedido X" or body starts with "Pedido X:", then "X" is the customer name.

Return ONLY valid JSON, no markdown, no explanation:
{
  "customer": "Name of the single customer found, or null",
  "items": [
    { "description": "...", "quantity": 12, "code": "...", "brand": "...", "color": "..." }
  ]
}

MESSAGE CONTENT:
${text}`

    let responseText: string
    try {
        responseText = await extraerJSONConContinuacion(
            prompt,
            "You are a data extraction assistant. Always respond with valid JSON only. No markdown, no explanation, no code fences.",
            "pedido",
        )
    } catch (e: any) {
        throw new Error(`Claude falló al procesar el texto del email: ${e.message || 'error desconocido'}`)
    }

    const parsedData = tryParseJson(responseText)

    if (!parsedData) {
        console.error("[processOrderText] JSON parse failed. Response length:", responseText.length, "| Sample:", responseText.slice(0, 300))
        throw new Error("No se pudo interpretar la respuesta de la IA para el texto del pedido")
    }

    return await processMatches(parsedData)
}

/**
 * Llama a Claude para extraer un pedido y, si la respuesta se corta por límite de longitud
 * (stop_reason === "max_tokens"), pide LO QUE FALTA y lo une.
 *
 * Cómo continúa: el modelo actual no acepta que el último mensaje sea del asistente (el
 * "prefill" de Haiku 4.5 devuelve error 400), y pedirle "seguí desde el último carácter" puede
 * devolver texto repetido o con formato y romper el JSON. Por eso NO se pegan textos: de la
 * respuesta cortada se rescatan los renglones COMPLETOS, y se vuelve a pedir el mismo mensaje
 * diciendo cuántos renglones ya están y cuál fue el último, para que devuelva un JSON solo con
 * los que siguen. Al final se arma un único JSON { customer, items }.
 *
 * Garantía dura: o devuelve el pedido COMPLETO, o lanza un error explícito.
 * Nunca devuelve un pedido cortado en silencio.
 */
const MAX_CONTINUACIONES = 10

/**
 * De un JSON posiblemente cortado: los renglones completos de "items" y el cliente, si llegó a
 * escribirse. Recorre el texto carácter por carácter sabiendo cuándo está dentro de un texto
 * entre comillas, así una descripción con { o } ("trapo {gris}") no parte el renglón.
 *   items       renglones enteros y bien formados
 *   ilegibles   renglones que CERRARON pero no se pudieron interpretar (no se pierden en silencio:
 *               quien llama corta con un error)
 *   incompleto  el texto terminó en medio de un renglón (el corte por longitud: es lo esperado)
 */
function rescatarRenglones(texto: string): { customer: string | null | undefined; items: any[]; ilegibles: number; incompleto: boolean } {
    const items: any[] = []
    let ilegibles = 0
    const clave = texto.indexOf('"items"')
    const abre = clave >= 0 ? texto.indexOf("[", clave) : -1
    let incompleto = false
    if (abre >= 0) {
        let enTexto = false, escape = false, nivel = 0, inicio = -1
        for (let i = abre + 1; i < texto.length; i++) {
            const c = texto[i]
            if (enTexto) {
                if (escape) escape = false
                else if (c === "\\") escape = true
                else if (c === '"') enTexto = false
                continue
            }
            if (c === '"') { enTexto = true; continue }
            if (c === "{") { if (nivel === 0) inicio = i; nivel++; continue }
            if (c === "}") {
                if (nivel > 0 && --nivel === 0 && inicio >= 0) {
                    try {
                        const it = JSON.parse(texto.slice(inicio, i + 1))
                        if (it && typeof it === "object") items.push(it); else ilegibles++
                    } catch { ilegibles++ }
                    inicio = -1
                }
                continue
            }
            if (c === "]" && nivel === 0) break   // fin de la lista
        }
        incompleto = nivel > 0 || enTexto
    }
    let customer: string | null | undefined
    const c = /"customer"\s*:\s*("(?:[^"\\]|\\.)*"|null)/.exec(texto)
    if (c) { try { customer = JSON.parse(c[1]) } catch { customer = undefined } }
    return { customer, items, ilegibles, incompleto }
}

async function extraerJSONConContinuacion(
    prompt: string,
    system: string,
    contexto: string,
): Promise<string> {
    let customer: string | null | undefined
    const items: any[] = []
    let huboCorte = false

    for (let intento = 0; intento <= MAX_CONTINUACIONES; intento++) {
        const pedido = items.length === 0 ? prompt : `${prompt}

IMPORTANT — CONTINUATION: a previous answer for this same message was cut off by the length limit.
The first ${items.length} items were ALREADY extracted, in the order they appear in the message. The LAST one already extracted is:
${JSON.stringify(items[items.length - 1])}
Now return ONLY this JSON, with the items that come AFTER that one in the message (do NOT repeat any item already extracted; if there are none left, return an empty list):
{ "customer": null, "items": [ ... ] }`

        // Streaming obligatorio: con max_tokens alto el SDK rechaza la llamada
        // no-streaming (riesgo de superar 10 min). finalMessage() junta el
        // mensaje completo y nos da stop_reason igual que create().
        const stream = anthropic.messages.stream({
            model: MODELO_CLAUDE.liviano,
            max_tokens: 64000, // entra un pedido de ~500 ítems de una (el modelo llega a 128.000)
            // sin temperature: los modelos actuales no la aceptan (error 400)
            output_config: { effort: ESFUERZO_SIMPLE },
            system,
            messages: [{ role: "user", content: pedido }],
        })
        const msg = await stream.finalMessage()

        if (seNego(msg)) {
            throw new Error(`La IA no pudo procesar el ${contexto} (se negó a contestar). No se importó nada: cargalo a mano o probá de nuevo.`)
        }
        // La respuesta puede empezar con un bloque de pensamiento: se lee el texto, no content[0]
        const trozo = textoDeRespuesta(msg)
        const cortada = msg.stop_reason === "max_tokens"

        // Camino normal: terminó de una. Se devuelve tal cual (lo interpreta quien llama, como siempre)
        if (!cortada && !huboCorte) return trozo

        const parte = rescatarRenglones(trozo)
        // Un renglón que cerró y no se pudo leer NO se saltea: se corta acá, nunca se importa de menos
        if (parte.ilegibles > 0) {
            throw new Error(`La IA devolvió ${parte.ilegibles} renglón(es) del ${contexto} que no se pudieron interpretar. No se importó nada para no cargar el ${contexto} incompleto: volvé a importarlo o dividilo en dos.`)
        }
        if (customer === undefined && parte.customer !== undefined && items.length === 0) customer = parte.customer
        if (cortada && parte.items.length === 0) {
            throw new Error(`La IA no llegó a escribir más renglones del ${contexto} (se quedó sin espacio). No se importó nada: dividilo en dos y volvé a importarlo.`)
        }
        items.push(...parte.items)
        huboCorte = true

        if (!cortada) {
            // Terminó: un único JSON con todo lo rescatado
            return JSON.stringify({ customer: customer ?? null, items })
        }
        console.warn(`[extraerJSON ${contexto}] Respuesta cortada por límite de longitud, se pide lo que falta (intento ${intento + 1}). Renglones hasta ahora: ${items.length}`)
    }

    // Agotamos las continuaciones y SIGUE cortada: fallar fuerte, nunca devolver parcial.
    throw new Error(
        `El ${contexto} es demasiado largo: la IA no terminó de extraerlo tras ${MAX_CONTINUACIONES} continuaciones. ` +
        `Dividí el ${contexto} en dos y volvé a importarlo. (No se importó nada para evitar cargar datos incompletos.)`
    )
}

/**
 * Result from multi-customer email body analysis
 */
export interface MultiOrderParseResult {
    orders: Array<{
        customer: string | null
        items: ParsedItem[]
        parseResult: ParseResult
    }>
    attachmentHints: Array<{
        customer: string
        filenameHint: string | null
    }>
}

/**
 * Process order text that may contain MULTIPLE orders for DIFFERENT customers.
 * Returns separate ParseResults for each customer/order found.
 * Also extracts "attachment hints" — when the body says something like
 * "el excel es de juanenea" or "el pedido del archivo adjunto es de X".
 */
export async function processOrderTextMulti(text: string): Promise<MultiOrderParseResult> {
    const generationConfig = {
        maxOutputTokens: 16384,
        temperature: 0.1,
        responseMimeType: "application/json",
    }
    const model = genAI.getGenerativeModel({ model: GEMINI_MODEL, generationConfig })

    const prompt = `
    Analyze this email/message content. It may contain MULTIPLE separate orders for DIFFERENT customers.
    
    STRICT RULES:
    1. A single email body might say something like:
       "Pedido chin chu lin:
        12 colgate clasico x70
        1 caja trapo gris eco max
        
        El pedido del excel es de juanenea gabriel"
       In this case, there are TWO things happening:
       a) Items listed directly in the body belong to customer "chin chu lin"
       b) An ATTACHMENT is referenced for customer "juanenea gabriel" — this goes in "attachmentHints"
    
    2. For each separate ORDER with items listed in the body, create a separate entry in the "orders" array.
    3. Each order MUST have its own "customer" name (extracted from patterns like "Pedido X:", "Cliente: X", etc.)
    4. If text references an attachment/excel/file belonging to a different customer (e.g. "el excel es de X", 
       "el pedido del archivo es de X", "lo del excel es pedido de X"), add that to "attachmentHints".
    5. Do NOT create order items for references to attachments — those items are IN the attachments, not in the body.
    6. If there's only ONE customer and items are listed, return a single order.
    7. Phrases like "Gracias", "Saludos" are NOT items.

    JSON Structure:
    {
      "orders": [
        {
          "customer": "chin chu lin",
          "items": [
            { "description": "colgate clasico x70", "quantity": 12 },
            { "description": "caja trapo gris eco max", "quantity": 1 }
          ]
        }
      ],
      "attachmentHints": [
        {
          "customer": "juanenea gabriel",
          "filenameHint": "excel" 
        }
      ]
    }

    If the body has NO items listed (only references to attachments), return:
    { "orders": [], "attachmentHints": [...] }

    MESSAGE CONTENT:
    ${text}
    `

    const result = await withGeminiRetry(() => model.generateContent(prompt))
    const response = await result.response
    const responseText = response.text()
    const parsedData = tryParseJson(responseText)

    if (!parsedData) {
        throw new Error("Failed to parse AI multi-order response")
    }

    const multiResult: MultiOrderParseResult = {
        orders: [],
        attachmentHints: parsedData.attachmentHints || [],
    }

    // Process each order separately through the matching pipeline
    const rawOrders = parsedData.orders || []
    for (const rawOrder of rawOrders) {
        if (!rawOrder.items || rawOrder.items.length === 0) continue

        const matchData = {
            customer: rawOrder.customer || null,
            items: rawOrder.items,
        }

        try {
            const parseResult = await processMatches(matchData)
            multiResult.orders.push({
                customer: rawOrder.customer || null,
                items: parseResult.items,
                parseResult,
            })
        } catch (err) {
            console.error(`[processOrderTextMulti] Error processing order for ${rawOrder.customer}:`, err)
        }
    }

    return multiResult
}

/**
 * Shared logic to match detected items with the database
 */
export async function processMatches(parsedData: any): Promise<ParseResult> {
    const processedItems: ParsedItem[] = []
    let needsReviewCount = 0

    const itemsToProcess = parsedData.items || []

    // Items procesados secuencialmente para no disparar múltiples llamadas Gemini simultáneas
    for (const item of itemsToProcess) {
        const processItemPromises = [item].map(async (item: any) => {
            let match: any = null
            let confidence: "HIGH" | "MEDIUM" | "LOW" = "LOW"

            const baseDescription = item.description || item.originalText || ""
            const originalTextForFrontend = `${item.code ? item.code + " " : ""}${baseDescription}`.trim() || "ARTÍCULO SIN DESCRIPCIÓN"

            try {
                const supabase = createAdminClient()

                // ═══════════════════════════════════════════════════════════════
                // PASO 1: BÚSQUEDA EXACTA POR SKU (MULTIVARIANTE DE CEROS)
                // Maneja casos como "000022" → "22", "22" → "000022", EAN13, etc.
                // ═══════════════════════════════════════════════════════════════
                // La IA suele devolver el código CON el numeral/paréntesis ("#112225",
                // "(#040377)"). Sacamos esos símbolos para poder matchear contra el SKU limpio.
                let rawCode = item.code ? String(item.code).trim().replace(/[#()]/g, "").trim() : ""

                // Extraer código de paréntesis: "(#000022)" o "(033100)"
                if (!rawCode && baseDescription) {
                    const codeInParens = baseDescription.match(/\(#?(\d+)\)/)
                    if (codeInParens) rawCode = codeInParens[1]
                }

                // Código con numeral pegado, sin paréntesis: "#106229 JABON..." (formato Megasur)
                if (!rawCode && baseDescription) {
                    const hashCode = baseDescription.match(/#\s*(\d{2,})/)
                    if (hashCode) rawCode = hashCode[1]
                }

                // Primer token numérico del texto como fallback de código
                if (!rawCode && baseDescription) {
                    const firstNumeric = baseDescription.trim().match(/^(\d{2,10})(?:\s|$)/)
                    if (firstNumeric) rawCode = firstNumeric[1]
                }

                if (rawCode !== "") {
                    const stripped = rawCode.replace(/^0+/, '') || '0'
                    const padded6 = /^\d+$/.test(stripped) ? stripped.padStart(6, '0') : null

                    // Intentar: código exacto → sin ceros → con padding de 6 dígitos
                    const codesToTry = Array.from(new Set([rawCode, stripped, ...(padded6 ? [padded6] : [])]))

                    for (const code of codesToTry) {
                        const { data } = await supabase
                            .from("articulos")
                            .select("id, descripcion, sku")
                            .eq("activo", true) // un dado de baja (ej. "062216") tapaba al real ("62216")
                            .ilike("sku", code)
                            .limit(1)
                            .maybeSingle()
                        if (data) { match = data; confidence = "HIGH"; break }
                    }

                    // Buscar como EAN13 si es un número largo
                    if (!match && /^\d{8,14}$/.test(stripped)) {
                        const { data: eanMatch } = await supabase
                            .from("articulos")
                            .select("id, descripcion, sku")
                            .eq("activo", true)
                            .contains("ean13", [stripped])
                            .limit(1)
                            .maybeSingle()
                        if (eanMatch) { match = eanMatch; confidence = "HIGH" }
                    }
                }

                // Primer token alfanumérico del texto (e.g. "ABC-123 descripcion" → buscar SKU "ABC-123")
                if (!match && baseDescription) {
                    const firstWordMatch = baseDescription.trim().match(/^([A-Za-z0-9\-_]{3,20})(?:\s|$)/)
                    if (firstWordMatch) {
                        const { data } = await supabase
                            .from("articulos")
                            .select("id, descripcion, sku")
                            .eq("activo", true)
                            .ilike("sku", firstWordMatch[1])
                            .limit(1)
                            .maybeSingle()
                        if (data) { match = data; confidence = "HIGH" }
                    }
                }

                // ═══════════════════════════════════════════════════════════════
                // PASO 2: BÚSQUEDA VECTORIAL SEMÁNTICA
                // Query limpio sin números puros para mejor embedding semántico
                // ═══════════════════════════════════════════════════════════════
                if (!match) {
                    const stripped = rawCode ? rawCode.replace(/^0+/, '') || '0' : ''
                    // No agregar código numérico puro al query semántico (arruina el embedding)
                    const codeForQuery = (!stripped || /^\d+$/.test(stripped)) ? '' : stripped
                    const searchQuery = [codeForQuery, item.brand || "", baseDescription, item.color || ""].filter(Boolean).join(" ").trim()

                    if (searchQuery.length > 2) {
                        const candidates = await searchProductsByVector(searchQuery, 0.35, 8)
                        if (candidates && candidates.length > 0) {
                            const best = candidates[0]
                            if (best.similarity > 0.82) { match = best; confidence = "HIGH" }
                            else if (best.similarity > 0.70) { match = best; confidence = "MEDIUM" }
                            else if (best.similarity > 0.50) { match = best; confidence = "LOW" }
                        }
                    }
                }

                // ═══════════════════════════════════════════════════════════════
                // PASO 3: INTERPRETACIÓN CON GEMINI
                // Para abreviaturas: "edt x40ml" → "eau de toilette x40ml"
                // Solo si no hayamos match o es LOW confidence
                // ═══════════════════════════════════════════════════════════════
                if (!match || confidence === "LOW") {
                    const aiQuery = [item.brand || "", baseDescription, item.color || ""].filter(Boolean).join(" ").trim()
                    if (aiQuery.length > 2) {
                        const aiCandidates = await searchProductsByVector(aiQuery, 0.25, 6)
                        if (aiCandidates && aiCandidates.length > 0) {
                            // Si tenemos código numérico, filtrar candidatos que tengan ese SKU exacto
                            const rawStripped = rawCode ? rawCode.replace(/^0+/, '') || '0' : ''
                            let filteredCandidates = aiCandidates
                            if (rawStripped && /^\d+$/.test(rawStripped) && parseInt(rawStripped) > 0) {
                                const byCode = aiCandidates.filter((c: any) =>
                                    String(c.sku || c.codigo_interno || '').replace(/^0+/, '') === rawStripped
                                )
                                if (byCode.length > 0) filteredCandidates = byCode
                            }

                            try {
                                const { GoogleGenerativeAI } = await import("@google/generative-ai")
                                const geminiKey = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || ""
                                if (geminiKey) {
                                    const genAI = new GoogleGenerativeAI(geminiKey)
                                    const model = genAI.getGenerativeModel({
                                        model: GEMINI_MODEL,
                                        generationConfig: { temperature: 0.1, responseMimeType: "application/json", maxOutputTokens: 2048 } // antes 64: el modelo piensa dentro del tope (lib/ai/gemini-model.ts)
                                    })
                                    const candidateList = filteredCandidates.map((c: any, i: number) =>
                                        `${i + 1}. SKU:${c.sku || c.codigo_interno} - ${c.descripcion}`
                                    ).join("\n")
                                    const prompt = `Artículo del pedido: "${originalTextForFrontend}"\nCandidatos del inventario:\n${candidateList}\n\n¿Cuál corresponde? (considerá: edt=eau de toilette, edc=eau de cologne, edp=eau de parfum, deo=desodorante, shamp=shampoo, crema=cream). Número del candidato o 0 si ninguno. JSON: {"match": número}`
                                    const res = await withGeminiRetry(() => model.generateContent(prompt))
                                    let textObj = res.response.text().trim()
                                    if (textObj.startsWith("\`\`\`json")) {
                                        textObj = textObj.replace(/^\`\`\`json/, "").replace(/\`\`\`$/, "").trim()
                                    } else if (textObj.startsWith("\`\`\`")) {
                                        textObj = textObj.replace(/^\`\`\`/, "").replace(/\`\`\`$/, "").trim()
                                    }
                                    
                                    const parsed = JSON.parse(textObj)
                                    const idx = parseInt(parsed.match) - 1
                                    if (idx >= 0 && idx < filteredCandidates.length) {
                                        const aiMatch = filteredCandidates[idx]
                                        if (!match || confidence === "LOW") {
                                            match = aiMatch
                                            confidence = "MEDIUM"
                                            console.log(`[processMatches] 🧠 IA interpretó "${originalTextForFrontend}" → SKU:${aiMatch.sku || aiMatch.codigo_interno} "${aiMatch.descripcion}"`)
                                        }
                                    }
                                }
                            } catch (aiErr: any) {
                                // La IA falló, no es bloqueante
                                console.log(`[processMatches] IA interpretation skipped: ${aiErr.message || aiErr}`)
                            }
                        }
                    }
                }

                // ═══════════════════════════════════════════════════════════════
                // PASO 4: EXTRACCIÓN SEMÁNTICA ESTRUCTURADA (Deep Fallback)
                // ═══════════════════════════════════════════════════════════════
                if (!match && baseDescription.length > 3) {
                    try {
                        const { GoogleGenerativeAI } = await import("@google/generative-ai")
                        const geminiKey = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || ""
                        if (geminiKey) {
                            const genAI = new GoogleGenerativeAI(geminiKey)
                            const model = genAI.getGenerativeModel({
                                model: GEMINI_MODEL,
                                generationConfig: { temperature: 0.1, responseMimeType: "application/json", maxOutputTokens: 2048 } // antes 128: el modelo piensa dentro del tope (lib/ai/gemini-model.ts)
                            })
                            const prompt = `Extraé los atributos clave del artículo comercial: "${originalTextForFrontend}".
Incluí proveedor, tipo de artículo, marca, color, fracciones, unidades por paquete, si tiene.
Ignorá cantidades iniciales del pedido (ej si dice '10 cajas toalla', ignorá '10' y 'cajas'). 
Devolvé UNICAMENTE las palabras fundamentales sueltas en minúsculas en un JSON array ["palabra1", "palabra2"]. Si la sigla tiene puntos, quitalos (ej. "o.b" -> "ob").`
                            
                            const res = await withGeminiRetry(() => model.generateContent(prompt))
                            let textObj = res.response.text().trim()
                            if (textObj.startsWith("\`\`\`json")) textObj = textObj.replace(/^\`\`\`json/, "").replace(/\`\`\`$/, "").trim()
                            else if (textObj.startsWith("\`\`\`")) textObj = textObj.replace(/^\`\`\`/, "").replace(/\`\`\`$/, "").trim()

                            const keywords = JSON.parse(textObj)
                            
                            if (Array.isArray(keywords) && keywords.length > 0) {
                                // Limpieza final de keywords cortas/ruido
                                const validKeywords = keywords
                                    .map(k => String(k).replace(/[.\-]/g, '').trim()) // quitar puntos e.g O.B -> ob
                                    .filter(k => k.length >= 2 && !['de', 'la', 'con', 'sin', 'un', 'una', 'el', 'los', 'las', 'por', 'uni', 'cajas', 'bulto'].includes(k)) 
                                
                                if (validKeywords.length > 0) {
                                    let rpcQuery = supabase.from("articulos").select("id, descripcion, sku").eq("activo", true)
                                    // AND ILIKE estricto: la descripción debió haber matcheado CADA palabra
                                    for (const kw of validKeywords) {
                                        rpcQuery = rpcQuery.ilike("descripcion", `%${kw}%`)
                                    }
                                    
                                    const { data: deepMatches } = await rpcQuery.limit(2)
                                    // Solo asignamos si hay una sola coincidencia exacta y clara para no mezclar artículos
                                    if (deepMatches && deepMatches.length === 1) {
                                        match = deepMatches[0]
                                        confidence = "LOW"
                                        console.log(`[processMatches] 🔬 Deep Fallback "${originalTextForFrontend}" -> Keywords: [${validKeywords.join(', ')}] -> ÚNICO MATCH: ${match.descripcion}`)
                                    } else if (deepMatches && deepMatches.length > 1) {
                                        console.log(`[processMatches] 🔬 Deep Fallback "${originalTextForFrontend}" -> Encontró múltiples opciones. Se ignora para evitar colisiones.`)
                                    } else {
                                        // Último intento: reemplazar regex 'x'
                                        // A veces "x8" en el sistema está como "x 8", si validKeywords tiene una X y numero ej "x8", no lo encuentra. 
                                        console.log(`[processMatches] 🔬 Deep Fallback "${originalTextForFrontend}" -> Keywords: [${validKeywords.join(', ')}] -> SIN MATCH DIRECTO.`)
                                    }
                                }
                            }
                        }
                    } catch (e: any) {
                        console.log(`[processMatches] Error en Deep Fallback: ${e.message}`)
                    }
                }

            } catch (e: any) {
                console.error(`Error matching item '${item.description}':`, e.message || e)
            }

            // Hidratar campos completos del artículo (la vectorial y algunos pasos solo
            // devuelven id/descripción/sku → el frontend mostraba "SIN BULTO / SIN EAN" y
            // el pedido se creaba sin precio_base).
            if (match?.id) {
                try {
                    const sbH = createAdminClient()
                    const { data: full } = await sbH
                        .from("articulos")
                        .select("id, sku, descripcion, ean13, codigo_bulto, unidades_por_bulto, precio_base, precio_base_contado, cantidad_fraccion")
                        .eq("id", match.id)
                        .maybeSingle()
                    if (full) match = { ...match, ...full }
                } catch { /* si falla, dejamos el match como estaba */ }
            }

            if (match) {
                console.log(`[processMatches] ✅ "${originalTextForFrontend}" → SKU:${match.sku || match.codigo_interno || '?'} "${match.descripcion || '?'}" [${confidence}]`)
            } else {
                console.log(`[processMatches] ❌ "${originalTextForFrontend}" → SIN MATCH`)
            }

            // Fracción = cantidad mínima (Juan 26/11/2026): el Excel dice 6 y la fracción es 12 → 12
            const cantidadLeida = parseMonto(item.quantity) || 0 // la IA puede devolver "1.500" / "2,5"
            const cantidad = match ? ajustarAFraccion(cantidadLeida, match.cantidad_fraccion) : cantidadLeida
            if (cantidad !== cantidadLeida) console.log(`[processMatches] fracción: "${originalTextForFrontend}" ${cantidadLeida} → ${cantidad}`)
            return {
                originalText: originalTextForFrontend,
                quantity: cantidad,
                matchedProduct: match,
                confidence: confidence,
                cantidadLeida,
                ...(cantidad !== cantidadLeida ? { fraccionAplicada: Number(match?.cantidad_fraccion) || undefined } : {}),
            }
        })

        const batchResults = await Promise.all(processItemPromises)
        for (const res of batchResults) {
            if (res.confidence !== "HIGH") needsReviewCount++
            processedItems.push(res)
        }
    }

    let candidateCustomerData = null
    const customerStr = parsedData.headerCustomer || parsedData.customer

    if (customerStr && typeof customerStr === 'string' && customerStr.trim().length > 0) {
        try {
            const supabase = createAdminClient()
            let cleanStr = customerStr.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/cliente:?\s*/g, '')
            // Comas, paréntesis y % rompen el filtro .or() de PostgREST
            cleanStr = sanitizarOr(cleanStr)

            let { data: exactClientMatch } = cleanStr
                ? await supabase
                    .from("clientes")
                    .select("id, razon_social, nombre")
                    .or(`razon_social.ilike.%${cleanStr}%,nombre.ilike.%${cleanStr}%`)
                    .limit(1)
                    .maybeSingle()
                : { data: null }

            if (exactClientMatch) {
                candidateCustomerData = exactClientMatch
                // console.log(`Matched customer '${customerStr}' EXACTLY to DB client:`, candidateCustomerData.razon_social)
            } else {
                const searchParts = cleanStr.split(' ').filter((p: string) => p.length >= 3)

                if (searchParts.length > 0) {
                    let query = supabase.from("clientes").select("id, razon_social, nombre")
                    const orQueries = searchParts.map((part: string) => `razon_social.ilike.%${part}%,nombre.ilike.%${part}%`).join(',')
                    query = query.or(orQueries)

                    const { data: clientesEncontrados } = await query

                    if (clientesEncontrados && clientesEncontrados.length > 0) {
                        let bestMatch = clientesEncontrados[0]
                        let maxScore = -1
                        for (const c of clientesEncontrados) {
                            let score = 0
                            const normRazon = (c.razon_social || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
                            const normNombre = (c.nombre || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
                            for (const p of searchParts) {
                                if (normRazon.includes(p)) score += 2
                                if (normNombre.includes(p)) score += 1
                            }
                            if (score > maxScore) {
                                maxScore = score
                                bestMatch = c
                            }
                        }
                        candidateCustomerData = bestMatch
                        // console.log(`Matched customer '${customerStr}' FUZZY to DB client:`, candidateCustomerData.razon_social)
                    } else {
                        // console.log(`Could not find a DB match for customer string: '${customerStr}'`)
                    }
                }
            }
        } catch (err) {
            console.error("Error searching customer candidate:", err)
        }
    }

    if (process.env.NODE_ENV !== 'production') {
        console.log(`[DEV-CLIENT] extractedHeaderCustomer=${parsedData.headerCustomer || 'null'} geminiCustomer=${parsedData.customer || 'null'} matchedClient=${candidateCustomerData?.razon_social || 'null'}`);
    }

    return {
        candidateCustomer: customerStr || null,
        candidateCustomerData,
        items: processedItems,
        totalDetected: processedItems.length,
        needsReview: needsReviewCount,
        rawAnalysis: parsedData
    }
}

/**
 * Extract readable text content from an EML (RFC 822) email string.
 * Handles multipart MIME, quoted-printable, and base64 encoding.
 */
/** Tope de texto de un mail para la IA: solo contra basura gigante (un pedido de 500 renglones entra holgado) */
const TOPE_TEXTO_MAIL = 300_000

function extractEmlText(emlRaw: string): string {
    // Decode quoted-printable encoding
    function decodeQP(s: string): string {
        return s
            .replace(/=\r?\n/g, "")               // soft line breaks
            .replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    }

    // Strip HTML tags and decode common entities
    function stripHtml(html: string): string {
        return html
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<\/tr>/gi, "\n")
            .replace(/<\/td>/gi, " | ")
            .replace(/<\/th>/gi, " | ")
            .replace(/<[^>]+>/g, "")
            .replace(/&nbsp;/g, " ")
            .replace(/&amp;/g, "&")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&[a-z]+;/gi, " ")
            .replace(/[ \t]{2,}/g, " ")
            .trim()
    }

    // Parse a single MIME part: extract headers + body text
    function extractPartText(part: string): string {
        const sep = part.indexOf("\r\n\r\n") !== -1 ? "\r\n\r\n" : "\n\n"
        const sepIdx = part.indexOf(sep)
        if (sepIdx === -1) return ""
        const headers = part.slice(0, sepIdx).toLowerCase()
        let body = part.slice(sepIdx + sep.length)

        // Skip non-text parts
        if (headers.includes("content-type: image/") ||
            headers.includes("content-type: application/") ||
            headers.includes("content-disposition: attachment")) {
            return ""
        }

        // Decode transfer encoding
        if (headers.includes("content-transfer-encoding: base64")) {
            try {
                body = Buffer.from(body.replace(/\s/g, ""), "base64").toString("utf-8")
            } catch { return "" }
        } else if (headers.includes("content-transfer-encoding: quoted-printable")) {
            body = decodeQP(body)
        }

        // Strip HTML
        if (headers.includes("content-type: text/html")) {
            return stripHtml(body)
        }
        return body.trim()
    }

    // Find boundary for multipart emails
    const boundaryMatch = emlRaw.match(/boundary="?([^"\r\n;]+)"?/i)
    if (boundaryMatch) {
        const boundary = boundaryMatch[1].trim()
        const parts = emlRaw.split(new RegExp(`--${boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:--)?`))
        const texts = parts.map(extractPartText).filter(Boolean)
        // Antes se cortaba en 8000: un mail largo (texto + HTML) perdía los últimos renglones sin avisar
        if (texts.length > 0) return texts.join("\n").slice(0, TOPE_TEXTO_MAIL)
    }

    // No multipart — treat whole email as a single part
    return extractPartText(emlRaw) || emlRaw.slice(0, TOPE_TEXTO_MAIL)
}

/**
 * Fallback parser for truncated JSON
 */
function tryParseJson(str: string) {
    try {
        return JSON.parse(str)
    } catch (e) {
        // Attempt to close truncation
        let fixed = str.trim()
        // Strip markdown code fences (```json ... ``` or ``` ... ```)
        fixed = fixed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim()
        if (fixed.endsWith(",")) fixed = fixed.slice(0, -1)

        // Count braces and brackets
        const openBraces = (fixed.match(/\{/g) || []).length
        const closeBraces = (fixed.match(/\}/g) || []).length
        const openBrackets = (fixed.match(/\[/g) || []).length
        const closeBrackets = (fixed.match(/\]/g) || []).length

        // Add missing closing elements
        for (let i = 0; i < (openBrackets - closeBrackets); i++) fixed += "]"
        for (let i = 0; i < (openBraces - closeBraces); i++) fixed += "}"

        try {
            return JSON.parse(fixed)
        } catch (e2) {
            return null
        }
    }
}
