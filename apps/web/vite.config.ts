import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `/api` and `/mcp` go to the mock API by default; point VERBATIM_API at apps/api once it runs.
// `/downloads` (the extension zip and extension.json) is static in production; the mock serves it.
const api = process.env.VERBATIM_API ?? "http://127.0.0.1:5311";

export default defineConfig({
  plugins: [
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
      quoteStyle: "double",
      semicolons: true,
    }),
    react(),
  ],
  server: {
    port: 5310,
    strictPort: true,
    proxy: {
      "/api": { target: api, changeOrigin: false },
      "/mcp": { target: api, changeOrigin: false },
      "/downloads": { target: api, changeOrigin: false },
    },
  },
  preview: { port: 5310, strictPort: true },
});
