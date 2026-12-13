import path from "path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import gameBuildOutput from "./scripts/build-output"

// https://vite.dev/config/
export default defineConfig({
  base: './',
  plugins: [react(), gameBuildOutput()],
  server: {
    port: 3000,
  },
  build: {
    rollupOptions: {
      output: {
        // Big libraries get their own long-lived chunks (cached across game updates).
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined
          if (id.includes("@dimforge/rapier3d")) return "rapier"
          if (id.includes("/three/")) return "three"
          if (id.includes("socket.io") || id.includes("engine.io")) return "net"
          if (id.includes("/react") || id.includes("/scheduler/")) return "react"
          return undefined
        },
      },
    },
    // Rapier's compat build embeds its WASM (~2.3 MB) in its own lazily loaded chunk.
    chunkSizeWarningLimit: 2600,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
