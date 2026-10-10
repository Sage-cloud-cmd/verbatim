import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
// Both without imports of their own, so the config loads them as they are.
import { earlyScript } from "./src/api/earlyScript.ts";
import { PAGE_SIZE, TRANSCRIPT_LIMIT } from "./src/api/sizes.ts";

// `/api` and `/mcp` go to the mock API by default; point VERBATIM_API at apps/api once it runs.
// `/downloads` (the extension zip and extension.json) is static in production; the mock serves it.
const api = process.env.VERBATIM_API ?? "http://127.0.0.1:5311";

/**
 * The pages nearly every visit shows: the shell, the library and a video. Their code comes with
 * the first files instead of being asked for after the page has started; the rest (settings,
 * admin, the guides, login, upload links) is fetched when opened.
 */
const FIRST_WAVE_ROUTES = new Set(["__root__", "/_app", "/_app/", "/_app/videos/$id"]);

const EARLY_MARK = "<!--early-requests-->";

/** Puts the script that starts the page's first API requests where index.html marks it. */
function earlyRequests(): Plugin {
  return {
    name: "verbatim:early-requests",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        if (!html.includes(EARLY_MARK)) throw new Error(`index.html lost its ${EARLY_MARK} mark`);
        const script = earlyScript(PAGE_SIZE, TRANSCRIPT_LIMIT);
        return html.replace(EARLY_MARK, `<script>${script}</script>`);
      },
    },
  };
}

export default defineConfig({
  plugins: [
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
      quoteStyle: "double",
      semicolons: true,
      codeSplittingOptions: {
        splitBehavior: ({ routeId }) => (FIRST_WAVE_ROUTES.has(routeId) ? [] : undefined),
      },
    }),
    react(),
    earlyRequests(),
  ],
  build: {
    rolldownOptions: {
      // contract and core only define things. A module of theirs that no page uses (the MCP tool
      // definitions) is left out, and one only a rare page uses (the password rules) goes with
      // that page, instead of both riding along in the first files because an index names them.
      treeshake: {
        moduleSideEffects: [{ test: /\/packages\/(?:contract|core)\/src\//, sideEffects: false }],
      },
      output: {
        codeSplitting: {
          groups: [
            // The libraries change only when one is upgraded: in a file of their own, a release
            // of our own code leaves them in the browser's cache.
            {
              name: "vendor",
              test: /\/node_modules\/(?:react|react-dom|scheduler|@tanstack\/[^/]+|zod|marked)\//,
              priority: 10,
            },
          ],
        },
      },
    },
  },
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
