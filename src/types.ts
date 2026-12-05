export type AlertSource = "NCHMF" | "GDACS" | "USGS" | "OPEN_METEO";

export type AlertCategory =
  | "STORM"
  | "FLOOD"
  | "LANDSLIDE"
  | "EARTHQUAKE"
  | "HEAVY_RAIN"
  | "EXTREME_HEAT"
  | "COLD_SURGE"
  | "STRONG_WIND"
  | "AIR_QUALITY"
  | "OTHER";

export type AlertSeverity = "INFO" | "MODERATE" | "HIGH" | "CRITICAL";

export interface MonitoredLocation {
  id: string;
  name: string;
  region: string;
  lat: number;
  lon: number;
  enabled: number;
  rain_threshold_mm: number;
  wind_threshold_kmh: number;
  temp_high_c: number;
  temp_low_c: number;
  aqi_threshold: number;
  last_weather_json: string | null;
  last_checked_at: string | null;
}

export interface LocationWeatherSnapshot {
  temperature_c: number;
  apparent_temperature_c: number;
  humidity_pct: number;
  precipitation_mm: number;
  rain_mm: number;
  weather_code: number;
  weather_label: string;
  wind_speed_kmh: number;
  wind_gusts_kmh: number;
  us_aqi: number | null;
  pm2_5: number | null;
  uv_index: number | null;
  river_discharge_m3s: number | null;
  river_discharge_max_m3s: number | null;
  river_discharge_daily_m3s?: Array<number | null>;
  daily_forecast: Array<{
    date: string;
    weather_code: number;
    weather_label: string;
    temp_max_c: number;
    temp_min_c: number;
    precipitation_sum_mm: number;
    precipitation_probability_max?: number | null;
    uv_index_max?: number | null;
    apparent_temperature_max?: number | null;
    wind_gusts_max_kmh: number;
  }>;
  updated_at: string;
}

export interface AlertCandidate {
  id: string;
  source: AlertSource;
  category: AlertCategory;
  severity: AlertSeverity;
  title: string;
  region_or_location: string;
  raw_summary: string;
  source_url: string | null;
  lat: number | null;
  lon: number | null;
  detected_at: string;
}

export interface StoredAlert extends AlertCandidate {
  ai_summary: string | null;
  advice: string | null;
  notified_telegram: number;
  notified_at: string | null;
}

export interface ScanRun {
  id: string;
  trigger_type: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  sources_checked: number;
  new_alerts_count: number;
  telegram_sent_count: number;
  error_message: string | null;
}

export interface AppSettings {
  ai_summary_enabled: boolean;
  telegram_enabled: boolean;
  min_telegram_severity: AlertSeverity;
  telegram_chat_id: string;
}

export interface ScanWorkflowParams {
  triggerType: "cron" | "manual" | "telegram";
  requestedAt: string;
  forceNotify?: boolean;
}

export interface Env {
  DB: D1Database;
  AI: Ai;
  ASSETS: Fetcher;
  SCAN_WORKFLOW: Workflow<ScanWorkflowParams>;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
}

export const SEVERITY_RANK: Record<AlertSeverity, number> = {
  INFO: 1,
  MODERATE: 2,
  HIGH: 3,
  CRITICAL: 4,
};
