// Colores del catálogo al levantar un pedido. Los comparten la app del vendedor y el mostrador del
// ERP (mismo aspecto en los dos). Módulo PURO.

// ── Sistema visual del catálogo del vendedor ─────────────────────────
// Cada rubro tiene su tinte propio que acompaña toda la navegación:
// tarjeta de rubro → tarjetas de categoría → chips de subcategoría.
// Paleta Megasur: Perfumería = lavanda · Limpieza = cian · Bazar = arena (tono cálido suave).

export interface Tinte {
  bg: string
  bgSoft: string
  ink: string
  accent: string
  border: string
}

const TINTES: Record<string, Tinte> = {
  perfumeria: { bg: "#E6E7F7", bgSoft: "#F2F3FB", ink: "#3D406D", accent: "#6468A4", border: "#D9DAF3" },
  limpieza: { bg: "#DDF2F8", bgSoft: "#E9F7FA", ink: "#0F5473", accent: "#106F90", border: "#BEE7F1" },
  bazar: { bg: "#FBE9DA", bgSoft: "#FDF4EC", ink: "#7D3A0A", accent: "#9C490D", border: "#F6D3B6" },
}

const TINTE_NEUTRO: Tinte = { bg: "#F0F1F7", bgSoft: "#F7F8FC", ink: "#31354A", accent: "#5E6480", border: "#E3E5EF" }

function normalizar(s: string) {
  return (s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
}

export function tinteRubro(nombreOrSlug: string | null | undefined): Tinte {
  const n = normalizar(nombreOrSlug || "")
  if (n.includes("perfum")) return TINTES.perfumeria
  if (n.includes("limpieza")) return TINTES.limpieza
  if (n.includes("bazar")) return TINTES.bazar
  return TINTE_NEUTRO
}

// Tintes de las tres vistas transversales (banners). Ofertas = Ámbar Oferta (lo único comercial)
export const TINTE_NOVEDADES: Tinte = { bg: "#E6F4EE", bgSoft: "#F2FAF6", ink: "#0F5A3F", accent: "#15805A", border: "#C5E6D7" }
export const TINTE_OFERTAS: Tinte = { bg: "#FFEFC9", bgSoft: "#FFF7E6", ink: "#825307", accent: "#9B670B", border: "#FFD881" }
export const TINTE_HABITUALES: Tinte = { bg: "#E4E5F1", bgSoft: "#EEEEF6", ink: "#222561", accent: "#52569F", border: "#CFD0E4" }
