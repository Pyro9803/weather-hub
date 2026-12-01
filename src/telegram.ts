import type { AlertCategory, AlertSeverity, StoredAlert } from "./types";

const SEVERITY_BADGE: Record<AlertSeverity, string> = {
  CRITICAL: "🔴 CRITICAL",
  HIGH: "🟠 HIGH",
  MODERATE: "🟡 MODERATE",
  INFO: "🔵 INFO",
};

const CATEGORY_LABEL: Record<AlertCategory, string> = {
  STORM: "🌀 Tropical Cyclone / Storm",
  FLOOD: "🌊 Flood / Surge",
  LANDSLIDE: "⛰️ Flash Flood / Landslide",
  EARTHQUAKE: "🫨 Earthquake",
  HEAVY_RAIN: "⛈️ Heavy Rain / Thunderstorm",
  EXTREME_HEAT: "🔥 Extreme Heat",
  COLD_SURGE: "❄️ Cold Wave",
  STRONG_WIND: "💨 Strong Wind",
  AIR_QUALITY: "😷 Air Quality",
  OTHER: "⚠️ Weather / Hazard",
};

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function formatAlertTelegramHtml(alert: StoredAlert): string {
  const badge = SEVERITY_BADGE[alert.severity] ?? "⚠️ ADVISORY";
  const cat = CATEGORY_LABEL[alert.category] ?? "⚠️ Weather";
  const summary = alert.ai_summary || alert.raw_summary || "";
  const lines = [
    `<b>${badge} | ${cat}</b>`,
    `<b>${escapeHtml(alert.title)}</b>`,
    `📍 <b>Region:</b> ${escapeHtml(alert.region_or_location)}`,
    `📡 <b>Source:</b> ${escapeHtml(alert.source)}`,
  ];

  if (summary) {
    lines.push(`\n📝 <b>Summary:</b>\n${escapeHtml(summary)}`);
  }
  if (alert.advice) {
    lines.push(`\n🛡️ <b>Guidance:</b>\n${escapeHtml(alert.advice)}`);
  }
  if (alert.source_url) {
    lines.push(`\n🔗 <a href="${alert.source_url}">View source bulletin</a>`);
  }

  return lines.join("\n");
}

export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  htmlText: string,
): Promise<{ ok: boolean; error?: string }> {
  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: htmlText,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    return { ok: false, error: `Telegram HTTP ${response.status}: ${errText.slice(0, 200)}` };
  }
  return { ok: true };
}
