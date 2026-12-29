import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { randomUUID } from "node:crypto";
import { apiDevServer } from "./vite-plugins/api-dev-server";

const buildId = randomUUID();

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  define: {
    __BUILD_ID__: JSON.stringify(buildId),
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version || '0.0.0'),
  },
  optimizeDeps: {
    // List EVERY direct dependency that transitively imports React so they are
    // all pre-bundled in a single pass.  If any dep is missing here Vite may
    // re-optimise mid-session, producing a new browserHash that creates two
    // different React module instances → null dispatcher crash.
    include: [
      // ── Core React ──
      "react",
      "react-dom",
      "react-dom/client",
      "react/jsx-runtime",
      "react/jsx-dev-runtime",
      // ── Routing / state / data ──
      "react-router-dom",
      "@tanstack/react-query",
      "@tanstack/react-virtual",
      "react-hook-form",
      "@hookform/resolvers",
      "@supabase/supabase-js",
      // ── UI primitives (Radix) ──
      "@radix-ui/react-accordion",
      "@radix-ui/react-alert-dialog",
      "@radix-ui/react-aspect-ratio",
      "@radix-ui/react-avatar",
      "@radix-ui/react-checkbox",
      "@radix-ui/react-collapsible",
      "@radix-ui/react-context-menu",
      "@radix-ui/react-dialog",
      "@radix-ui/react-dropdown-menu",
      "@radix-ui/react-hover-card",
      "@radix-ui/react-label",
      "@radix-ui/react-menubar",
      "@radix-ui/react-navigation-menu",
      "@radix-ui/react-popover",
      "@radix-ui/react-progress",
      "@radix-ui/react-radio-group",
      "@radix-ui/react-scroll-area",
      "@radix-ui/react-select",
      "@radix-ui/react-separator",
      "@radix-ui/react-slider",
      "@radix-ui/react-slot",
      "@radix-ui/react-switch",
      "@radix-ui/react-tabs",
      "@radix-ui/react-toast",
      "@radix-ui/react-toggle",
      "@radix-ui/react-toggle-group",
      "@radix-ui/react-tooltip",
      // ── Other React-consuming libs ──
      "recharts",
      "sonner",
      "vaul",
      "cmdk",
      "embla-carousel-react",
      "input-otp",
      "next-themes",
      "lucide-react",
      "lottie-react",
      "react-day-picker",
      "react-resizable-panels",
      // ── Non-React but frequently imported (avoids re-optimization) ──
      "date-fns",
      "zod",
      "class-variance-authority",
      "clsx",
      "tailwind-merge",
    ],
  },
  server: {
    host: "localhost",
    port: 8080,
    // The HMR socket deliberately does NOT pin a port. It used to hardcode
    // 8080, which breaks the moment the dev server lands anywhere else — 8080
    // already taken, or a second server running. The client then fails to
    // reach the socket and Vite falls back to reloading the whole page over
    // and over, which reads as the app refreshing itself.
    hmr: {
      host: "localhost",
    },
  },
  // apiDevServer runs the `api/` functions on the dev server, which Vite
  // otherwise answers with index.html. Dev only — it drops out of the build.
  plugins: [
    react(),
    apiDevServer(),
    {
      name: "static-build-id",
      apply: "build",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ buildId }) });
      },
    },
  ],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "@": path.resolve(__dirname, "./src"),
      // Pin React to exact on-disk paths so every import resolves to the same
      // physical module — prevents dual-instance issues even if Vite re-bundles.
      react: path.resolve(__dirname, "node_modules/react"),
      "react-dom": path.resolve(__dirname, "node_modules/react-dom"),
    },
  },
  build: {
    sourcemap: 'hidden',
    rollupOptions: {
      output: {
        manualChunks: {
          "vendor-react": ["react", "react-dom"],
          "vendor-supabase": ["@supabase/supabase-js"],
          "vendor-ui": [
            "@radix-ui/react-dialog",
            "@radix-ui/react-dropdown-menu",
            "@radix-ui/react-select",
            "@radix-ui/react-tabs",
            "@radix-ui/react-toast",
            "@radix-ui/react-tooltip",
            "@radix-ui/react-popover",
            "@radix-ui/react-scroll-area",
            "@radix-ui/react-separator",
            "@radix-ui/react-slot",
            "class-variance-authority",
            "clsx",
            "tailwind-merge",
            "lucide-react",
          ],
          "vendor-query": ["@tanstack/react-query"],
          "vendor-charts": ["recharts"],
          "vendor-router": ["react-router-dom"],
        },
      },
    },
  },
}));
