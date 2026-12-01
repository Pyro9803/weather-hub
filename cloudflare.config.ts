import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
  accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
  worker: {
    name: "weather-hub",
    compatibilityDate: "2026-12-01",
    entrypoint: "./src/index.ts",
    workersDev: true,
    observability: {
      enabled: true,
      logs: { enabled: true },
      traces: { enabled: true },
    },
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*"],
    },
    env: {
      DB: bindings.d1({
        id: "9493c9b7-26a4-4666-b9ae-7162a4cccc96",
        name: "weather-hub-db",
      }),
      AI: bindings.ai(),
      ASSETS: bindings.assets(),
      SCAN_WORKFLOW: bindings.workflow({
        name: "weather-hub-workflow",
        worker: "weather-hub",
        exportName: "WeatherHubWorkflow",
      }),
    },
    exports: {
      WeatherHubWorkflow: exports.workflow({
        name: "weather-hub-workflow",
      }),
    },
    triggers: [
      triggers.scheduled({ schedule: "*/30 * * * *" }),
    ],
  },
});
