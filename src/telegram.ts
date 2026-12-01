import type { AlertCategory, AlertSeverity, StoredAlert } from "./types";

const SEVERITY_BADGE: Record<AlertSeverity, string> = {
  CRITICAL: "🔴 KHẨN CẤP",
  HIGH: "🟠 NGUY HIỂM",
  MODERATE: "🟡 CẢNH BÁO",
  INFO: "🔵 THÔNG TIN",
};

const CATEGORY_LABEL: Record<AlertCategory, string> = {
  STORM: "🌀 Bão / ATNĐ",
  FLOOD: "🌊 Lũ / Ngập lụt",
  LANDSLIDE: "⛰️ Lũ quét / Sạt lở",
  EARTHQUAKE: "🫨 Động đất",
  HEAVY_RAIN: "⛈️ Mưa lớn / Dông",
  EXTREME_HEAT: "🔥 Nắng nóng",
  COLD_SURGE: "❄️ Rét đậm / KKL",
  STRONG_WIND: "💨 Gió giật mạnh",
  AIR_QUALITY: "😷 Ô nhiễm không khí",
  OTHER: "⚠️ Thiên tai / Thời tiết",
};

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function formatAlertTelegramHtml(alert: StoredAlert): string {
  const badge = SEVERITY_BADGE[alert.severity] ?? "⚠️ CẢNH BÁO";
  const cat = CATEGORY_LABEL[alert.category] ?? "⚠️ Thời tiết";
  const summary = alert.ai_summary || alert.raw_summary || "";
  const lines = [
    `<b>${badge} | ${cat}</b>`,
    `<b>${escapeHtml(alert.title)}</b>`,
    `📍 <b>Khu vực:</b> ${escapeHtml(alert.region_or_location)}`,
    `📡 <b>Nguồn:</b> ${escapeHtml(alert.source)}`,
  ];

  if (summary) {
    lines.push(`\n📝 <b>Tóm tắt:</b>\n${escapeHtml(summary)}`);
  }
  if (alert.advice) {
    lines.push(`\n🛡️ <b>Khuyến nghị:</b>\n${escapeHtml(alert.advice)}`);
  }
  if (alert.source_url) {
    lines.push(`\n🔗 <a href="${alert.source_url}">Xem bản tin gốc</a>`);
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
