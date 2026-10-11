import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { build, defineConfig, type Plugin } from "vite";
// All without imports of their own, so the config loads them as they are.
import { earlyScript } from "./src/api/earlyScript.ts";
import { PAGE_SIZE, TRANSCRIPT_LIMIT } from "./src/api/sizes.ts";
import { BUILD_META } from "./src/sw/shell.ts";
import { SERVICE_WORKER } from "./src/sw/switch.ts";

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

/**
 * What a production build adds for the service worker. index.html gets the build's id: a hash of
 * the page and of every file name in the build (each carries a hash of its content), so it
 * changes exactly when something a browser would load does. And /sw.js is built: the worker
 * (src/sw/sw.ts), or with the switch off the one that removes it (src/sw/retire.ts). The worker is
 * bundled on its own, into one file without imports: a worker script cannot share the page's.
 */
function serviceWorker(): Plugin {
  let root = "";
  return {
    name: "verbatim:service-worker",
    apply: "build",
    configResolved(config) {
      root = config.root;
    },
    transformIndexHtml: {
      order: "post",
      handler(html, { bundle }) {
        const names = Object.keys(bundle ?? {}).sort();
        const id = createHash("sha256").update(html).update(names.join("\n")).digest("hex");
        return [
          {
            tag: "meta",
            attrs: { name: BUILD_META, content: id.slice(0, 16) },
            injectTo: "head-prepend",
          },
        ];
      },
    },
    async generateBundle() {
      const built = await build({
        configFile: false,
        root,
        logLevel: "warn",
        publicDir: false,
        build: {
          write: false,
          rolldownOptions: {
            input: resolve(root, "src/sw", SERVICE_WORKER ? "sw.ts" : "retire.ts"),
            output: { format: "iife", entryFileNames: "sw.js" },
          },
        },
      });
      const outputs = (Array.isArray(built) ? built : [built]).flatMap((one) =>
        "output" in one ? one.output : [],
      );
      const [script, ...rest] = outputs;
      if (script?.type !== "chunk" || rest.length > 0) {
        throw new Error("the service worker must build to exactly one file");
      }
      this.emitFile({ type: "asset", fileName: "sw.js", source: script.code });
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
    serviceWorker(),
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
