import { resolve } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import { HOST_APP_RENDERER_DEV_PORT } from "./src/main/host-app-ports";

export default defineConfig({
  main: {
    plugins: [
      externalizeDepsPlugin({
        exclude: ["@devlauncher/detectors", "@devlauncher/shared"],
      }),
    ],
    build: {
      rollupOptions: {
        input: {
          main: resolve(__dirname, "src/main/index.ts"),
        },
        output: {
          entryFileNames: "[name]/index.js",
        },
      },
    },
    resolve: {
      alias: {
        "@shared": resolve(__dirname, "../../packages/shared/src"),
        "@detectors": resolve(__dirname, "../../packages/detectors/src"),
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          preload: resolve(__dirname, "src/preload/index.ts"),
        },
        output: {
          entryFileNames: "[name]/index.js",
        },
      },
    },
  },
  renderer: {
    root: "src/renderer",
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/renderer/index.html"),
        },
        output: {
          entryFileNames: "assets/[name]-[hash].js",
          chunkFileNames: "assets/[name]-[hash].js",
          assetFileNames: "assets/[name]-[hash].[ext]",
        },
      },
    },
    resolve: {
      alias: {
        "@renderer": resolve(__dirname, "src/renderer/src"),
      },
    },
    plugins: [react()],
    css: {
      postcss: resolve(__dirname, "postcss.config.js"),
    },
    server: {
      port: HOST_APP_RENDERER_DEV_PORT,
      strictPort: true,
    },
  },
});
