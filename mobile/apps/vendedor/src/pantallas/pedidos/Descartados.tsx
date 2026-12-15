import { Pantalla, Vacio } from "../../ui"
import { TarjetaGuardado, useGuardadosPedido } from "../../ui-guardado"
import { DIAS_DESCARTADOS } from "../../datos/guardados"

/** /pedidos/descartados — un pedido descartado se puede recuperar unos días. */
export function Descartados() {
  const lista = useGuardadosPedido().filter((g) => g.clase === "descartado")
  return (
    <Pantalla titulo="Descartados">
      <div className="mx-auto w-full max-w-2xl space-y-3 p-4">
        <p className="text-sm text-gray-500">Se guardan {DIAS_DESCARTADOS} días en este teléfono.</p>
        {lista.length ? lista.map((g) => <TarjetaGuardado key={g.id} g={g} />) : <Vacio icono="🗑">No hay pedidos descartados.</Vacio>}
      </div>
    </Pantalla>
  )
}
