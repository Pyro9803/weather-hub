import type {
  AlertCandidate,
  AlertSeverity,
  AppSettings,
  MonitoredLocation,
  ScanRun,
  StoredAlert,
} from "./types";

export async function getAppSettings(db: D1Database): Promise<AppSettings> {
  const { results } = await db
    .prepare("SELECT key, value FROM app_settings")
    .all<{ key: string; value: string }>();

  const map = new Map<string, string>();
  for (const row of results ?? []) {
    map.set(row.key, row.value);
  }

  const rawSev = map.get("min_telegram_severity");
  const minSev: AlertSeverity =
    rawSev === "INFO" || rawSev === "MODERATE" || rawSev === "HIGH" || rawSev === "CRITICAL"
      ? rawSev
      : "MODERATE";

  return {
    ai_summary_enabled: map.get("ai_summary_enabled") !== "false",
    telegram_enabled: map.get("telegram_enabled") !== "false",
    min_telegram_severity: minSev,
    telegram_chat_id: map.get("telegram_chat_id") ?? "",
  };
}

export async function saveAppSetting(
  db: D1Database,
  key: string,
  value: string,
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .bind(key, value, new Date().toISOString())
    .run();
}

export async function getLocations(
  db: D1Database,
  onlyEnabled = false,
): Promise<MonitoredLocation[]> {
  const sql = onlyEnabled
    ? "SELECT * FROM monitored_locations WHERE enabled = 1 ORDER BY region, name"
    : "SELECT * FROM monitored_locations ORDER BY enabled DESC, region, name";
  const { results } = await db.prepare(sql).all<MonitoredLocation>();
  return results ?? [];
}

export async function updateLocationWeather(
  db: D1Database,
  id: string,
  snapshotJson: string,
  checkedAt: string,
): Promise<void> {
  await db
    .prepare(
      "UPDATE monitored_locations SET last_weather_json = ?, last_checked_at = ? WHERE id = ?",
    )
    .bind(snapshotJson, checkedAt, id)
    .run();
}

export async function updateLocationWeatherBatch(
  db: D1Database,
  updates: Array<{ id: string; snapshotJson: string; checkedAt: string }>,
): Promise<void> {
  if (updates.length === 0) return;
  const sql = "UPDATE monitored_locations SET last_weather_json = ?, last_checked_at = ? WHERE id = ?";
  await db.batch(
    updates.map((update) => db.prepare(sql).bind(update.snapshotJson, update.checkedAt, update.id)),
  );
}

export async function insertNewAlerts(
  db: D1Database,
  candidates: AlertCandidate[],
): Promise<StoredAlert[]> {
  if (candidates.length === 0) return [];

  const inserted: StoredAlert[] = [];
  const insertSql = `INSERT OR IGNORE INTO alerts
      (id, source, category, severity, title, region_or_location, raw_summary, source_url, lat, lon, detected_at, notified_telegram)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`;
  const results = await db.batch(
    candidates.map((c) =>
      db.prepare(insertSql).bind(
        c.id,
        c.source,
        c.category,
        c.severity,
        c.title,
        c.region_or_location,
        c.raw_summary,
        c.source_url,
        c.lat,
        c.lon,
        c.detected_at,
      ),
    ),
  );

  candidates.forEach((c, index) => {
    if ((results[index]?.meta?.changes ?? 0) > 0) {
      inserted.push({
        ...c,
        ai_summary: null,
        advice: null,
        notified_telegram: 0,
        notified_at: null,
      });
    }
  });
  return inserted;
}

export async function updateAlertAiSummary(
  db: D1Database,
  alertId: string,
  aiSummary: string,
  advice: string,
): Promise<void> {
  await db
    .prepare("UPDATE alerts SET ai_summary = ?, advice = ? WHERE id = ?")
    .bind(aiSummary, advice, alertId)
    .run();
}

export async function markAlertNotified(
  db: D1Database,
  alertId: string,
): Promise<void> {
  await db
    .prepare("UPDATE alerts SET notified_telegram = 1, notified_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), alertId)
    .run();
}

export async function listAlerts(
  db: D1Database,
  options: { source?: string; severity?: string; limit?: number } = {},
): Promise<StoredAlert[]> {
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (options.source && options.source !== "ALL") {
    conditions.push("source = ?");
    params.push(options.source);
  }
  if (options.severity && options.severity !== "ALL") {
    conditions.push("severity = ?");
    params.push(options.severity);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  params.push(limit);

  const { results } = await db
    .prepare(`SELECT * FROM alerts ${whereClause} ORDER BY detected_at DESC LIMIT ?`)
    .bind(...params)
    .all<StoredAlert>();

  return results ?? [];
}

export async function createScanRun(
  db: D1Database,
  id: string,
  triggerType: string,
): Promise<void> {
  await db
    .prepare(
      "INSERT OR REPLACE INTO scan_runs (id, trigger_type, status, started_at, sources_checked, new_alerts_count, telegram_sent_count) VALUES (?, ?, 'running', ?, 0, 0, 0)",
    )
    .bind(id, triggerType, new Date().toISOString())
    .run();
}

export async function finishScanRun(
  db: D1Database,
  id: string,
  data: {
    status: "completed" | "failed";
    sourcesChecked: number;
    newAlertsCount: number;
    telegramSentCount: number;
    errorMessage?: string | null;
  },
): Promise<void> {
  await db
    .prepare(
      `UPDATE scan_runs
         SET status = ?, finished_at = ?, sources_checked = ?, new_alerts_count = ?, telegram_sent_count = ?, error_message = ?
       WHERE id = ?`,
    )
    .bind(
      data.status,
      new Date().toISOString(),
      data.sourcesChecked,
      data.newAlertsCount,
      data.telegramSentCount,
      data.errorMessage ?? null,
      id,
    )
    .run();
}

export async function getActiveScanRunId(
  db: D1Database,
  maxAgeMinutes = 20,
): Promise<string | null> {
  const cutoff = new Date(Date.now() - maxAgeMinutes * 60_000).toISOString();
  const row = await db
    .prepare(
      "SELECT id FROM scan_runs WHERE status = 'running' AND started_at >= ? ORDER BY started_at DESC LIMIT 1",
    )
    .bind(cutoff)
    .first<{ id: string }>();
  return row?.id ?? null;
}

export async function listScanRuns(db: D1Database, limit = 15): Promise<ScanRun[]> {
  const { results } = await db
    .prepare("SELECT * FROM scan_runs ORDER BY started_at DESC LIMIT ?")
    .bind(limit)
    .all<ScanRun>();
  return results ?? [];
}
