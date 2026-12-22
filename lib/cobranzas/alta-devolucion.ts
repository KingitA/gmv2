/**
 * Da de alta la cabecera de una devolución con su número DEV-#####: el último usado + 1, con
 * reintentos si otra alta tomó el mismo a la vez. Contar filas chocaba contra el número único
 * cuando se había borrado alguna (22/12/2026). Es la misma regla que las altas de vendedor y chofer.
 */
export async function insertarDevolucionNumerada(supabase: any, fila: Record<string, unknown>, columnas = "*"): Promise<any> {
  const { data: ultimo, error: errUltimo } = await supabase
    .from("devoluciones")
    .select("numero_devolucion")
    .like("numero_devolucion", "DEV-%")
    .order("numero_devolucion", { ascending: false })
    .limit(1)
    .maybeSingle()
  if (errUltimo) throw errUltimo
  let proximo = (parseInt(String(ultimo?.numero_devolucion || "DEV-0").replace(/\D/g, ""), 10) || 0) + 1

  let choque: unknown = null
  for (let intento = 0; intento < 5; intento++, proximo++) {
    const { data, error } = await supabase
      .from("devoluciones")
      .insert({ ...fila, numero_devolucion: `DEV-${String(proximo).padStart(5, "0")}` })
      .select(columnas)
      .single()
    if (!error) return data
    if (error.code !== "23505") throw error // 23505 = número ya usado → prueba el siguiente
    choque = error
  }
  throw choque
}
