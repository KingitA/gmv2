import { defineConfig } from "vitest/config"
import { fileURLToPath } from "node:url"

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      // Handlers del servidor (lib/mobile/outbox) en pruebas de punta a punta
      "@": r("../../.."),
      "@gm/pricing": r("../../../lib/pricing/isomorfico.ts"),
      "@gm/contrato": r("../../../lib/mobile/contrato.ts"),
      "@gm/deposito": r("../../../lib/deposito/bonificados.ts"),
      "@gm/vendedor": r("../../../lib/vendedor/isomorfico.ts"),
      "@gm/condicion-pago": r("../../../lib/clientes/condicion-pago.ts"),
      "@gm/cheques": r("../../../lib/cheques/isomorfico.ts"),
      "@gm/cobro/conjunto": r("../../../lib/cobranzas/cobro-conjunto.ts"),
      "@gm/cobro": r("../../../lib/cobranzas/reglas-cobro.ts"),
      "@gm/formato": r("../../../lib/formato/index.ts"),
      "@gm/credicoop": r("../../../lib/bancos/credicoop/index.ts"),
      "@gm/core/ui": r("./src/ui/index.ts"),
      "@gm/core": r("./src/index.ts"),
    },
  },
  test: {
    environment: "node",
    setupFiles: ["fake-indexeddb/auto"],
    include: ["test/**/*.test.ts"],
  },
})
