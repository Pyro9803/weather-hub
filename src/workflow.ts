import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { summarizeAlertWithAi } from "./ai";
import {
  createScanRun,
  finishScanRun,
  getAppSettings,
  getLocations,
  insertNewAlerts,
  markAlertNotified,
  updateAlertAiSummary,
  updateLocationWeatherBatch,
} from "./db";
import {
  fetchGdacsAlerts,
  fetchLocationWeatherAndAlerts,
  fetchLocationsWeatherAndAlertsBatch,
  fetchNchmfAlerts,
  fetchUsgsEarthquakes,
  type LocationWeatherBatchResult,
} from "./sources";
import { formatAlertTelegramHtml, sendTelegramMessage } from "./telegram";
import {
  SEVERITY_RANK,
  type AlertCandidate,
  type Env,
  type ScanWorkflowParams,
  type StoredAlert,
} from "./types";

const STEP_RETRY_CONFIG = {
  retries: {
    limit: 2,
    delay: "5 seconds" as const,
    backoff: "exponential" as const,
  },
  timeout: "30 seconds" as const,
};

export class WeatherHubWorkflow extends WorkflowEntrypoint<Env, ScanWorkflowParams> {
  async run(event: WorkflowEvent<ScanWorkflowParams>, step: WorkflowStep) {
    const runId = event.instanceId;
    const triggerType = event.payload?.triggerType ?? "manual";
    let sourcesChecked = 0;

    try {
      const { locations, settings } = await step.do("load-config-and-locations", async () => {
        await createScanRun(this.env.DB, runId, triggerType);
        const [locs, cfg] = await Promise.all([
          getLocations(this.env.DB, true),
          getAppSettings(this.env.DB),
        ]);
        return { locations: locs, settings: cfg };
      });

      const nchmfAlerts = await step.do("fetch-nchmf-alerts", STEP_RETRY_CONFIG, async () => {
        try {
          return await fetchNchmfAlerts();
        } catch (err) {
          console.error(
            JSON.stringify({
              event: "nchmf_fetch_failed",
              runId,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
          return [] as AlertCandidate[];
        }
      });
      sourcesChecked += 1;

      const disasterAlerts = await step.do("fetch-gdacs-and-usgs", STEP_RETRY_CONFIG, async () => {
        const [gdacsRes, usgsRes] = await Promise.allSettled([
          fetchGdacsAlerts(),
          fetchUsgsEarthquakes(),
        ]);
        const list: AlertCandidate[] = [];
        if (gdacsRes.status === "fulfilled") {
          list.push(...gdacsRes.value);
        } else {
          console.error(
            JSON.stringify({ event: "gdacs_fetch_failed", runId, error: String(gdacsRes.reason) }),
          );
        }
        if (usgsRes.status === "fulfilled") {
          list.push(...usgsRes.value);
        } else {
          console.error(
            JSON.stringify({ event: "usgs_fetch_failed", runId, error: String(usgsRes.reason) }),
          );
        }
        return list;
      });
      sourcesChecked += 2;

      const weatherAlerts = await step.do(
        "fetch-monitored-locations-weather",
        STEP_RETRY_CONFIG,
        async () => {
          let results: LocationWeatherBatchResult[] = [];
          try {
            results = await fetchLocationsWeatherAndAlertsBatch(locations);
          } catch (batchError) {
            const batchMessage = batchError instanceof Error ? batchError.message : String(batchError);
            console.error(
              JSON.stringify({
                event: "batched_location_weather_failed",
                runId,
                error: batchMessage,
              }),
            );
            const canFallback = /HTTP 4\d\d|payloads for/.test(batchMessage);
            if (!canFallback) throw batchError;
            // Cap the fallback: individual calls cost 3 subrequests per city and can otherwise
            // exceed the Workers Free 50-subrequest cap during retries.
            const fallbackLocations = locations.slice(0, 8);
            if (locations.length > fallbackLocations.length) {
              console.error(
                JSON.stringify({
                  event: "location_weather_fallback_capped",
                  runId,
                  skippedLocations: locations.length - fallbackLocations.length,
                }),
              );
            }
            for (let i = 0; i < fallbackLocations.length; i += 4) {
              const chunk = await Promise.all(
                fallbackLocations.slice(i, i + 4).map(async (loc) => {
                  try {
                    const result = await fetchLocationWeatherAndAlerts(loc);
                    return { location: loc, ...result };
                  } catch (err) {
                    console.error(
                      JSON.stringify({
                        event: "location_weather_failed",
                        runId,
                        locationId: loc.id,
                        error: err instanceof Error ? err.message : String(err),
                      }),
                    );
                    return null;
                  }
                }),
              );
              results.push(...chunk.filter((result) => result !== null));
            }
          }

          try {
            await updateLocationWeatherBatch(
              this.env.DB,
              results.map((result) => ({
                id: result.location.id,
                snapshotJson: JSON.stringify(result.snapshot),
                checkedAt: result.snapshot.updated_at,
              })),
            );
          } catch (err) {
            console.error(
              JSON.stringify({
                event: "location_weather_snapshot_write_failed",
                runId,
                error: err instanceof Error ? err.message : String(err),
              }),
            );
          }
          return results.flatMap((result) => result.alerts);
        },
      );
      sourcesChecked += locations.length;

      const allCandidates = [...nchmfAlerts, ...disasterAlerts, ...weatherAlerts];

      const newAlerts = await step.do("dedup-and-store-alerts", async () => {
        return await insertNewAlerts(this.env.DB, allCandidates);
      });

      const enrichedAlerts: StoredAlert[] = await step.do(
        "summarize-with-workers-ai",
        {
          retries: { limit: 1, delay: "5 seconds" },
          timeout: "2 minutes",
        },
        async () => {
          if (!settings.ai_summary_enabled || newAlerts.length === 0) {
            return newAlerts;
          }

          // Cap AI summaries per run to stay comfortably within Workers AI free Neurons (10k/day)
          const toSummarize = newAlerts.slice(0, 6);
          const remaining = newAlerts.slice(6);
          const updated = await Promise.all(
            toSummarize.map(async (alert) => {
              const { ai_summary, advice } = await summarizeAlertWithAi(this.env.AI, alert);
              await updateAlertAiSummary(this.env.DB, alert.id, ai_summary, advice);
              return { ...alert, ai_summary, advice };
            }),
          );

          return [...updated, ...remaining];
        },
      );

      const telegramSentCount = await step.do(
        "notify-telegram",
        STEP_RETRY_CONFIG,
        async () => {
          const botToken = this.env.TELEGRAM_BOT_TOKEN;
          const chatId = settings.telegram_chat_id || this.env.TELEGRAM_CHAT_ID || "";
          if (!settings.telegram_enabled || !botToken || !chatId || enrichedAlerts.length === 0) {
            return 0;
          }

          const minRank = SEVERITY_RANK[settings.min_telegram_severity] ?? 2;
          const eligible = enrichedAlerts
            .filter((a) => SEVERITY_RANK[a.severity] >= minRank)
            .slice(0, 5); // Avoid flooding Telegram on initial seed scan

          let sent = 0;
          for (const alert of eligible) {
            const html = formatAlertTelegramHtml(alert);
            const res = await sendTelegramMessage(botToken, chatId, html);
            if (res.ok) {
              await markAlertNotified(this.env.DB, alert.id);
              sent += 1;
            } else {
              console.error(
                JSON.stringify({
                  event: "telegram_send_failed",
                  runId,
                  alertId: alert.id,
                  error: res.error,
                }),
              );
            }
          }
          return sent;
        },
      );

      const resultSummary = await step.do("finalize-scan-run", async () => {
        await finishScanRun(this.env.DB, runId, {
          status: "completed",
          sourcesChecked,
          newAlertsCount: newAlerts.length,
          telegramSentCount,
        });
        return {
          runId,
          sourcesChecked,
          candidatesFound: allCandidates.length,
          newAlertsCount: newAlerts.length,
          telegramSentCount,
        };
      });

      return resultSummary;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      await step.do("record-scan-failure", async () => {
        await finishScanRun(this.env.DB, runId, {
          status: "failed",
          sourcesChecked,
          newAlertsCount: 0,
          telegramSentCount: 0,
          errorMessage,
        });
      });
      throw err;
    }
  }
}
