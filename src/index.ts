import { summarizeAlertWithAi } from "./ai";
import {
  getAppSettings,
  getLocations,
  listAlerts,
  listScanRuns,
  saveAppSetting,
  updateAlertAiSummary,
  updateLocationWeather,
} from "./db";
import { fetchLocationWeatherAndAlerts } from "./sources";
import { formatAlertTelegramHtml, sendTelegramMessage } from "./telegram";
import type {
  AlertSeverity,
  Env,
  LocationWeatherSnapshot,
  MonitoredLocation,
  StoredAlert,
} from "./types";

export { WeatherHubWorkflow } from "./workflow";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);
  if (bufA.byteLength !== bufB.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < bufA.byteLength; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

function serializeLocation(loc: MonitoredLocation) {
  let weather: LocationWeatherSnapshot | null = null;
  if (loc.last_weather_json) {
    try {
      weather = JSON.parse(loc.last_weather_json) as LocationWeatherSnapshot;
    } catch {
      weather = null;
    }
  }
  return {
    id: loc.id,
    name: loc.name,
    region: loc.region,
    lat: loc.lat,
    lon: loc.lon,
    enabled: loc.enabled === 1,
    thresholds: {
      rain_threshold_mm: loc.rain_threshold_mm,
      wind_threshold_kmh: loc.wind_threshold_kmh,
      temp_high_c: loc.temp_high_c,
      temp_low_c: loc.temp_low_c,
      aqi_threshold: loc.aqi_threshold,
    },
    weather,
    last_checked_at: loc.last_checked_at,
  };
}

async function handleApiRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  try {
    // Health check
    if (path === "/api/health" && method === "GET") {
      return jsonResponse({ ok: true, service: "weather-hub", now: new Date().toISOString() });
    }

    // Search any city worldwide via Open-Meteo Geocoding API
    if (path === "/api/geocode" && method === "GET") {
      const q = (url.searchParams.get("q") ?? "").trim();
      if (q.length < 2) return jsonResponse({ results: [] });
      const geoRes = await fetch(
        `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=vi&format=json`,
        { signal: AbortSignal.timeout(8_000) },
      );
      if (!geoRes.ok) return jsonResponse({ results: [] });
      const geoData = (await geoRes.json()) as {
        results?: Array<{
          id: number;
          name: string;
          country?: string;
          admin1?: string;
          latitude: number;
          longitude: number;
        }>;
      };
      return jsonResponse({
        results: (geoData.results ?? []).map((r) => ({
          id: `city-${r.id}`,
          name: r.name,
          region: [r.country, r.admin1].filter(Boolean).join(" · ") || "Quốc tế",
          lat: r.latitude,
          lon: r.longitude,
        })),
      });
    }

    // Add a custom global city to monitored_locations
    if (path === "/api/locations" && method === "POST") {
      const body = (await request.json()) as {
        id?: string;
        name?: string;
        region?: string;
        lat?: number;
        lon?: number;
      };
      if (!body.name || typeof body.lat !== "number" || typeof body.lon !== "number") {
        return jsonResponse({ error: "Thiếu tên hoặc tọa độ địa điểm." }, 400);
      }
      const slug =
        (body.id && body.id.replace(/[^a-z0-9-_]/gi, "").toLowerCase()) ||
        `loc-${crypto.randomUUID().slice(0, 8)}`;
      const region = (body.region ?? "Quốc tế").trim() || "Quốc tế";
      await env.DB.prepare(
        `INSERT INTO monitored_locations (id, name, region, lat, lon, enabled)
         VALUES (?, ?, ?, ?, ?, 1)
         ON CONFLICT(id) DO UPDATE SET enabled = 1`,
      )
        .bind(slug, body.name.trim(), region, body.lat, body.lon)
        .run();

      const added = await env.DB.prepare("SELECT * FROM monitored_locations WHERE id = ?")
        .bind(slug)
        .first<MonitoredLocation>();
      if (added && !added.last_weather_json) {
        try {
          const { snapshot } = await fetchLocationWeatherAndAlerts(added);
          const snapJson = JSON.stringify(snapshot);
          await updateLocationWeather(env.DB, slug, snapJson, snapshot.updated_at);
          added.last_weather_json = snapJson;
          added.last_checked_at = snapshot.updated_at;
        } catch {}
      }
      return jsonResponse({ location: added ? serializeLocation(added) : null }, 201);
    }

    // Overview dashboard payload
    if (path === "/api/overview" && method === "GET") {
      const [locations, alerts, runs, settings] = await Promise.all([
        getLocations(env.DB, false),
        listAlerts(env.DB, { limit: 40 }),
        listScanRuns(env.DB, 10),
        getAppSettings(env.DB),
      ]);

      return jsonResponse({
        locations: locations.map(serializeLocation),
        alerts,
        runs,
        settings,
        telegramStatus: {
          hasBotToken: Boolean(env.TELEGRAM_BOT_TOKEN),
          hasChatId: Boolean(settings.telegram_chat_id || env.TELEGRAM_CHAT_ID),
          activeChatIdPreview: settings.telegram_chat_id
            ? settings.telegram_chat_id
            : env.TELEGRAM_CHAT_ID
              ? "(configured via secret)"
              : "",
        },
        serverTime: new Date().toISOString(),
      });
    }

    // Filtered alerts
    if (path === "/api/alerts" && method === "GET") {
      const source = url.searchParams.get("source") ?? undefined;
      const severity = url.searchParams.get("severity") ?? undefined;
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const alerts = await listAlerts(env.DB, { source, severity, limit });
      return jsonResponse({ alerts });
    }

    // On-demand AI summarize for a specific alert
    const summarizeMatch = path.match(/^\/api\/alerts\/([^/]+)\/summarize$/);
    if (summarizeMatch && method === "POST") {
      const alertId = decodeURIComponent(summarizeMatch[1]);
      const alert = await env.DB.prepare("SELECT * FROM alerts WHERE id = ?")
        .bind(alertId)
        .first<StoredAlert>();
      if (!alert) {
        return jsonResponse({ error: "Không tìm thấy cảnh báo này." }, 404);
      }
      const { ai_summary, advice } = await summarizeAlertWithAi(env.AI, alert);
      await updateAlertAiSummary(env.DB, alert.id, ai_summary, advice);
      return jsonResponse({ id: alert.id, ai_summary, advice });
    }

    // Trigger manual Workflow scan
    if (path === "/api/scan" && method === "POST") {
      const instance = await env.SCAN_WORKFLOW.create({
        params: {
          triggerType: "manual",
          requestedAt: new Date().toISOString(),
        },
      });
      const status = await instance.status();
      return jsonResponse({ instanceId: instance.id, status }, 202);
    }

    // Poll Workflow instance status
    const scanStatusMatch = path.match(/^\/api\/scan\/([^/]+)$/);
    if (scanStatusMatch && method === "GET") {
      const instanceId = decodeURIComponent(scanStatusMatch[1]);
      const instance = await env.SCAN_WORKFLOW.get(instanceId);
      const status = await instance.status();
      return jsonResponse({ instanceId, status });
    }

    // Update a monitored location (toggle enabled or update thresholds)
    const locMatch = path.match(/^\/api\/locations\/([^/]+)$/);
    if (locMatch && method === "PATCH") {
      const locId = decodeURIComponent(locMatch[1]);
      const existing = await env.DB.prepare("SELECT * FROM monitored_locations WHERE id = ?")
        .bind(locId)
        .first<MonitoredLocation>();
      if (!existing) {
        return jsonResponse({ error: "Không tìm thấy địa điểm." }, 404);
      }

      const body = (await request.json()) as {
        enabled?: boolean;
        rain_threshold_mm?: number;
        wind_threshold_kmh?: number;
        temp_high_c?: number;
        temp_low_c?: number;
        aqi_threshold?: number;
      };

      const enabled =
        typeof body.enabled === "boolean" ? (body.enabled ? 1 : 0) : existing.enabled;
      const rain =
        typeof body.rain_threshold_mm === "number" && body.rain_threshold_mm > 0
          ? body.rain_threshold_mm
          : existing.rain_threshold_mm;
      const wind =
        typeof body.wind_threshold_kmh === "number" && body.wind_threshold_kmh > 0
          ? body.wind_threshold_kmh
          : existing.wind_threshold_kmh;
      const tempHigh =
        typeof body.temp_high_c === "number" ? body.temp_high_c : existing.temp_high_c;
      const tempLow =
        typeof body.temp_low_c === "number" ? body.temp_low_c : existing.temp_low_c;
      const aqi =
        typeof body.aqi_threshold === "number" && body.aqi_threshold > 0
          ? Math.round(body.aqi_threshold)
          : existing.aqi_threshold;

      await env.DB.prepare(
        `UPDATE monitored_locations
            SET enabled = ?, rain_threshold_mm = ?, wind_threshold_kmh = ?,
                temp_high_c = ?, temp_low_c = ?, aqi_threshold = ?
          WHERE id = ?`,
      )
        .bind(enabled, rain, wind, tempHigh, tempLow, aqi, locId)
        .run();

      const updated: MonitoredLocation = {
        ...existing,
        enabled,
        rain_threshold_mm: rain,
        wind_threshold_kmh: wind,
        temp_high_c: tempHigh,
        temp_low_c: tempLow,
        aqi_threshold: aqi,
      };

      // If newly enabled and has no weather snapshot yet, fetch immediately
      if (enabled === 1 && !existing.last_weather_json) {
        try {
          const { snapshot } = await fetchLocationWeatherAndAlerts(updated);
          const snapJson = JSON.stringify(snapshot);
          await updateLocationWeather(env.DB, locId, snapJson, snapshot.updated_at);
          updated.last_weather_json = snapJson;
          updated.last_checked_at = snapshot.updated_at;
        } catch (err) {
          console.error(
            JSON.stringify({
              event: "immediate_location_fetch_failed",
              locId,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      }

      return jsonResponse({ location: serializeLocation(updated) });
    }

    // Save app settings
    if (path === "/api/settings" && method === "PUT") {
      const body = (await request.json()) as {
        ai_summary_enabled?: boolean;
        telegram_enabled?: boolean;
        min_telegram_severity?: AlertSeverity;
        telegram_chat_id?: string;
      };

      if (typeof body.ai_summary_enabled === "boolean") {
        await saveAppSetting(env.DB, "ai_summary_enabled", String(body.ai_summary_enabled));
      }
      if (typeof body.telegram_enabled === "boolean") {
        await saveAppSetting(env.DB, "telegram_enabled", String(body.telegram_enabled));
      }
      if (
        body.min_telegram_severity &&
        ["INFO", "MODERATE", "HIGH", "CRITICAL"].includes(body.min_telegram_severity)
      ) {
        await saveAppSetting(env.DB, "min_telegram_severity", body.min_telegram_severity);
      }
      if (typeof body.telegram_chat_id === "string") {
        await saveAppSetting(env.DB, "telegram_chat_id", body.telegram_chat_id.trim());
      }

      const settings = await getAppSettings(env.DB);
      return jsonResponse({ settings });
    }

    // Test Telegram notification
    if (path === "/api/telegram/test" && method === "POST") {
      const settings = await getAppSettings(env.DB);
      const botToken = env.TELEGRAM_BOT_TOKEN;
      const chatId = settings.telegram_chat_id || env.TELEGRAM_CHAT_ID || "";
      if (!botToken) {
        return jsonResponse(
          {
            ok: false,
            error:
              "Chưa cấu hình secret TELEGRAM_BOT_TOKEN trên Worker. Hãy chạy: npx wrangler secret put TELEGRAM_BOT_TOKEN --name weather-hub",
          },
          400,
        );
      }
      if (!chatId) {
        return jsonResponse(
          { ok: false, error: "Chưa nhập Telegram Chat ID trong phần Cài đặt (hoặc secret TELEGRAM_CHAT_ID)." },
          400,
        );
      }

      const res = await sendTelegramMessage(
        botToken,
        chatId,
        "<b>✅ Kết nối Weather Hub thành công!</b>\n\n" +
          "Trung tâm theo dõi thời tiết, không khí & thiên tai (chạy trên Cloudflare Workers + Workflows + D1 + Workers AI) đã sẵn sàng gửi thông báo cho bạn.",
      );
      if (!res.ok) {
        return jsonResponse({ ok: false, error: res.error }, 502);
      }
      return jsonResponse({ ok: true, message: "Đã gửi tin nhắn kiểm tra tới Telegram!" });
    }

    // Telegram Bot Webhook (supports /start, /thoitiet, /canhbao, /quet)
    if (path === "/api/telegram/webhook" && method === "POST") {
      if (env.TELEGRAM_WEBHOOK_SECRET) {
        const headerSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "";
        if (!timingSafeEqual(headerSecret, env.TELEGRAM_WEBHOOK_SECRET)) {
          return jsonResponse({ error: "Unauthorized" }, 401);
        }
      }
      if (!env.TELEGRAM_BOT_TOKEN) {
        return jsonResponse({ ok: true });
      }

      const update = (await request.json()) as {
        message?: { chat?: { id?: number }; text?: string };
      };
      const chatId = update.message?.chat?.id;
      const text = update.message?.text?.trim() ?? "";
      if (!chatId || !text) {
        return jsonResponse({ ok: true });
      }

      const botToken = env.TELEGRAM_BOT_TOKEN;
      ctx.waitUntil(
        (async () => {
          const cmd = text.split(/\s+/)[0].toLowerCase();
          if (cmd === "/start" || cmd === "/help") {
            await sendTelegramMessage(
              botToken,
              String(chatId),
              `<b>🌦️ Weather Hub Bot</b>\n` +
                `Chat ID của bạn: <code>${chatId}</code>\n\n` +
                `Các lệnh hỗ trợ:\n` +
                `• /thoitiet — Xem thời tiết hiện tại các địa điểm đang theo dõi\n` +
                `• /canhbao — Xem 3 bản tin thời tiết / thiên tai mới nhất\n` +
                `• /quet — Kích hoạt quét dữ liệu mới ngay lập tức`,
            );
          } else if (cmd === "/thoitiet") {
            const locs = await getLocations(env.DB, true);
            const lines = ["<b>🌡️ Thời tiết các tỉnh đang theo dõi:</b>\n"];
            for (const loc of locs) {
              const s = serializeLocation(loc);
              if (s.weather) {
                lines.push(
                  `• <b>${s.name}</b>: ${s.weather.temperature_c.toFixed(1)}°C (${s.weather.weather_label}) | 💧 ${s.weather.humidity_pct}% | 💨 gió giật ${s.weather.wind_gusts_kmh.toFixed(0)} km/h | AQI ${s.weather.us_aqi ?? "N/A"}`,
                );
              } else {
                lines.push(`• <b>${s.name}</b>: Chưa có dữ liệu (hãy gõ /quet)`);
              }
            }
            await sendTelegramMessage(botToken, String(chatId), lines.join("\n"));
          } else if (cmd === "/canhbao") {
            const alerts = await listAlerts(env.DB, { limit: 3 });
            if (alerts.length === 0) {
              await sendTelegramMessage(
                botToken,
                String(chatId),
                "✅ Hiện chưa ghi nhận cảnh báo thiên tai mới nào.",
              );
            } else {
              for (const alert of alerts) {
                await sendTelegramMessage(botToken, String(chatId), formatAlertTelegramHtml(alert));
              }
            }
          } else if (cmd === "/quet") {
            const inst = await env.SCAN_WORKFLOW.create({
              params: { triggerType: "telegram", requestedAt: new Date().toISOString() },
            });
            await sendTelegramMessage(
              botToken,
              String(chatId),
              `🔄 Đã kích hoạt Workflow quét dữ liệu mới (ID: <code>${inst.id}</code>). Nếu có cảnh báo mới sẽ tự động gửi ngay!`,
            );
          }
        })(),
      );

      return jsonResponse({ ok: true });
    }

    return jsonResponse({ error: "API route not found" }, 404);
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "api_error",
        method,
        path,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return jsonResponse(
      { error: err instanceof Error ? err.message : "Internal server error" },
      500,
    );
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      return handleApiRequest(request, env, ctx);
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      (async () => {
        const instance = await env.SCAN_WORKFLOW.create({
          params: {
            triggerType: "cron",
            requestedAt: new Date(controller.scheduledTime).toISOString(),
          },
        });
        console.log(
          JSON.stringify({
            event: "cron_workflow_triggered",
            cron: controller.cron,
            instanceId: instance.id,
          }),
        );
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
