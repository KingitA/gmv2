import { redirect, type RouteObject } from "react-router"
import { Inicio } from "./pantallas/Inicio"
import { Billetera } from "./pantallas/Billetera"
import { MisViajes } from "./pantallas/MisViajes"
import { PagoBuscar, PagoCliente, PagoDetalle, Pagos } from "./pantallas/Pagos"
import { ViajeRuta } from "./pantallas/ViajeConsulta"
import { Cliente } from "./pantallas/Cliente"
import { Cobrar } from "./pantallas/Cobrar"

// Convención (MOBILE.md §8): cada pantalla que el chofer percibe como pantalla es una
// RUTA (entrada de historial). En la web /chofer eran vistas por useState + useBackTrap.
//  - Hojas/confirmaciones: ?ver=<nombre> (push) — atrás las cierra
//  - Tabs, filtros, búsqueda, acordeones: ?tab= ?q= ?abierto= (replace, sin historial)
// La jerarquía es profunda: inicio → viaje → cliente → cobrar. La devolución es un modal del cliente (21/12/2026).
// La matriz completa del botón atrás está en MOBILE.md → "Chofer → Navegación".
export const rutas: RouteObject[] = [
  { path: "/", element: <Inicio /> },
  { path: "/billetera", element: <Billetera /> },
  { path: "/viajes", element: <MisViajes /> },
  { path: "/viajes/:viajeId", element: <ViajeRuta /> },
  // Padre lógico de la ficha (abierta sin historial, atrás vuelve al viaje, no al inicio)
  { path: "/viajes/:viajeId/clientes", loader: ({ params }) => redirect(`/viajes/${params.viajeId}`) },
  { path: "/viajes/:viajeId/clientes/:clienteId", element: <Cliente /> },
  { path: "/viajes/:viajeId/clientes/:clienteId/cobrar", element: <Cobrar /> },
  { path: "/viajes/:viajeId/clientes/:clienteId/devolucion", loader: ({ params }) => redirect(`/viajes/${params.viajeId}/clientes/${params.clienteId}`) },
  // Pagos (14/12/2026): lo cobrado y el cobro FUERA de un viaje (la misma pantalla Cobrar, sin :viajeId)
  { path: "/pagos", element: <Pagos /> },
  { path: "/pagos/nuevo", element: <PagoBuscar /> },
  { path: "/pagos/nuevo/:clienteId", element: <PagoCliente /> },
  { path: "/pagos/nuevo/:clienteId/cobrar", element: <Cobrar /> },
  { path: "/pagos/:pagoId", element: <PagoDetalle /> },
]
