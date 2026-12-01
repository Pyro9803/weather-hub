-- Weather Hub Schema (Global + Regional Presets)

CREATE TABLE IF NOT EXISTS monitored_locations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  region TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  rain_threshold_mm REAL NOT NULL DEFAULT 15.0,
  wind_threshold_kmh REAL NOT NULL DEFAULT 50.0,
  temp_high_c REAL NOT NULL DEFAULT 38.0,
  temp_low_c REAL NOT NULL DEFAULT 12.0,
  aqi_threshold INTEGER NOT NULL DEFAULT 150,
  last_weather_json TEXT,
  last_checked_at TEXT
);

CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  category TEXT NOT NULL,
  severity TEXT NOT NULL,
  title TEXT NOT NULL,
  region_or_location TEXT NOT NULL,
  raw_summary TEXT,
  ai_summary TEXT,
  advice TEXT,
  source_url TEXT,
  lat REAL,
  lon REAL,
  detected_at TEXT NOT NULL,
  notified_telegram INTEGER NOT NULL DEFAULT 0,
  notified_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_alerts_detected_at ON alerts(detected_at DESC);
CREATE INDEX IF NOT EXISTS idx_alerts_severity ON alerts(severity);
CREATE INDEX IF NOT EXISTS idx_alerts_source ON alerts(source);

CREATE TABLE IF NOT EXISTS scan_runs (
  id TEXT PRIMARY KEY,
  trigger_type TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  sources_checked INTEGER NOT NULL DEFAULT 0,
  new_alerts_count INTEGER NOT NULL DEFAULT 0,
  telegram_sent_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO monitored_locations (id, name, region, lat, lon, enabled) VALUES
  ('hanoi', 'Hanoi', 'Vietnam · North', 21.0285, 105.8542, 1),
  ('haiphong', 'Hai Phong', 'Vietnam · North', 20.8449, 106.6881, 0),
  ('quangninh', 'Ha Long (Quang Ninh)', 'Vietnam · North', 20.9599, 107.0425, 0),
  ('laocai', 'Sa Pa (Lao Cai)', 'Vietnam · North', 22.4809, 103.9755, 0),
  ('thanhhoa', 'Thanh Hoa', 'Vietnam · Central', 19.8067, 105.7852, 0),
  ('nghean', 'Vinh (Nghe An)', 'Vietnam · Central', 18.6796, 105.6813, 0),
  ('hue', 'Hue', 'Vietnam · Central', 16.4637, 107.5909, 0),
  ('danang', 'Da Nang', 'Vietnam · Central', 16.0544, 108.2022, 1),
  ('quangngai', 'Quang Ngai', 'Vietnam · Central', 15.1214, 108.8044, 0),
  ('khanhhoa', 'Nha Trang (Khanh Hoa)', 'Vietnam · Central', 12.2388, 109.1967, 0),
  ('daklak', 'Buon Ma Thuot (Dak Lak)', 'Vietnam · Central Highlands', 12.6667, 108.0500, 0),
  ('lamdong', 'Da Lat (Lam Dong)', 'Vietnam · Central Highlands', 11.9404, 108.4583, 0),
  ('hcm', 'Ho Chi Minh City', 'Vietnam · South', 10.8231, 106.6297, 1),
  ('cantho', 'Can Tho', 'Vietnam · South', 10.0452, 105.7469, 0),
  ('tokyo', 'Tokyo', 'Japan', 35.6762, 139.6503, 0),
  ('seoul', 'Seoul', 'South Korea', 37.5665, 126.9780, 0),
  ('singapore', 'Singapore', 'Singapore', 1.3521, 103.8198, 0),
  ('bangkok', 'Bangkok', 'Thailand', 13.7563, 100.5018, 0),
  ('london', 'London', 'United Kingdom', 51.5072, -0.1276, 0),
  ('newyork', 'New York', 'United States', 40.7128, -74.0060, 0);

INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES
  ('ai_summary_enabled', 'true', datetime('now')),
  ('telegram_enabled', 'true', datetime('now')),
  ('min_telegram_severity', 'MODERATE', datetime('now'));
