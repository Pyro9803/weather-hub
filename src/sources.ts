import type {
  AlertCandidate,
  AlertCategory,
  AlertSeverity,
  LocationWeatherSnapshot,
  MonitoredLocation,
} from "./types";

const REQUEST_TIMEOUT_MS = 10_000;

export function decodeWmoCode(code: number): string {
  const map: Record<number, string> = {
    0: "Trời quang",
    1: "Ít mây",
    2: "Có mây",
    3: "Nhiều mây",
    45: "Sương mù",
    48: "Sương mù dày",
    51: "Mưa phùn nhẹ",
    53: "Mưa phùn vừa",
    55: "Mưa phùn dày",
    61: "Mưa nhẹ",
    63: "Mưa vừa",
    65: "Mưa to",
    71: "Tuyết nhẹ",
    80: "Mưa rào nhẹ",
    81: "Mưa rào vừa",
    82: "Mưa rào rất to",
    95: "Dông kèm mưa",
    96: "Dông kèm mưa đá nhẹ",
    99: "Dông mạnh kèm mưa đá",
  };
  return map[code] ?? `Mã thời tiết ${code}`;
}

function classifyVietnameseHeadline(text: string): {
  category: AlertCategory;
  severity: AlertSeverity;
} {
  const lower = text.toLowerCase();
  if (lower.includes("siêu bão") || lower.includes("tin bão khẩn cấp") || lower.includes("bão số")) {
    return { category: "STORM", severity: "CRITICAL" };
  }
  if (lower.includes("áp thấp nhiệt đới") || lower.includes("tin bão") || lower.includes("cảnh báo bão")) {
    return { category: "STORM", severity: "HIGH" };
  }
  if (lower.includes("lũ quét") || lower.includes("sạt lở") || lower.includes("sụt lún")) {
    return { category: "LANDSLIDE", severity: "HIGH" };
  }
  if (lower.includes("lũ khẩn cấp") || lower.includes("lũ đặc biệt lớn")) {
    return { category: "FLOOD", severity: "CRITICAL" };
  }
  if (lower.includes("tin lũ") || lower.includes("cảnh báo lũ") || lower.includes("ngập lụt") || lower.includes("triều cường")) {
    return { category: "FLOOD", severity: "HIGH" };
  }
  if (lower.includes("mưa lớn") || lower.includes("mưa dông") || lower.includes("lốc") || lower.includes("sét") || lower.includes("mưa đá")) {
    return { category: "HEAVY_RAIN", severity: "MODERATE" };
  }
  if (lower.includes("gió mạnh") || lower.includes("sóng lớn")) {
    return { category: "STRONG_WIND", severity: "MODERATE" };
  }
  if (lower.includes("rét đậm") || lower.includes("rét hại") || lower.includes("không khí lạnh")) {
    return { category: "COLD_SURGE", severity: "MODERATE" };
  }
  if (lower.includes("nắng nóng")) {
    return { category: "EXTREME_HEAT", severity: "MODERATE" };
  }
  return { category: "OTHER", severity: "INFO" };
}

function extractRegionHint(title: string): string {
  const regions = [
    "Bắc Bộ",
    "Trung Bộ",
    "Nam Bộ",
    "Tây Nguyên",
    "Biển Đông",
    "Hà Nội",
    "Hải Phòng",
    "Quảng Ninh",
    "Thanh Hóa",
    "Nghệ An",
    "Hà Tĩnh",
    "Quảng Trị",
    "Huế",
    "Đà Nẵng",
    "Quảng Ngãi",
    "Gia Lai",
    "Đắk Lắk",
    "Khánh Hòa",
    "Lâm Đồng",
    "TP. Hồ Chí Minh",
    "Cần Thơ",
    "Cà Mau",
  ];
  const matched = regions.filter((r) => title.toLowerCase().includes(r.toLowerCase()));
  return matched.length > 0 ? matched.slice(0, 3).join(", ") : "Việt Nam";
}

function isDisasterHeadline(href: string, title: string): boolean {
  const hay = `${href} ${title}`.toLowerCase();
  const keywords = [
    "canh-bao",
    "tin-bao",
    "ap-thap",
    "tin-lu",
    "lu-quet",
    "sat-lo",
    "mua-lon",
    "mua-dong",
    "gio-manh",
    "ret-dam",
    "ret-hai",
    "nang-nong",
    "trieu-cuong",
    "cảnh báo",
    "tin bão",
    "áp thấp nhiệt đới",
    "lũ quét",
    "sạt lở",
    "tin lũ",
    "mưa lớn",
    "dông",
  ];
  return keywords.some((kw) => hay.includes(kw));
}

/**
 * Fetches official warnings from NCHMF (nchmf.gov.vn/kttv/) using streaming HTMLRewriter
 * so we never buffer the entire HTML page into memory.
 */
export async function fetchNchmfAlerts(): Promise<AlertCandidate[]> {
  const url = "https://www.nchmf.gov.vn/kttv/";
  const response = await fetch(url, {
    headers: {
      "User-Agent": "Weather-Hub-Worker/1.0 (+https://developers.cloudflare.com/workers)",
      Accept: "text/html,application/xhtml+xml",
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`NCHMF returned HTTP ${response.status}`);
  }

  const collected = new Map<string, { href: string; title: string }>();
  let currentHref: string | null = null;
  let currentText = "";

  const rewriter = new HTMLRewriter().on("a[href]", {
    element(el) {
      const href = el.getAttribute("href");
      const titleAttr = el.getAttribute("title") ?? "";
      if (!href || !href.includes("post")) {
        currentHref = null;
        return;
      }
      const normalizedHref = href.startsWith("http")
        ? href
        : `https://www.nchmf.gov.vn${href.startsWith("/") ? "" : "/"}${href}`;
      currentHref = normalizedHref;
      currentText = titleAttr.trim();
      el.onEndTag(() => {
        if (currentHref) {
          const cleanTitle = currentText.replace(/\s+/g, " ").trim();
          const postIdMatch = currentHref.match(/post(\d+)\.html/i);
          const key = postIdMatch ? postIdMatch[1] : currentHref;
          if (cleanTitle.length >= 12 && isDisasterHeadline(currentHref, cleanTitle)) {
            if (!collected.has(key)) {
              collected.set(key, { href: currentHref, title: cleanTitle });
            }
          }
        }
        currentHref = null;
        currentText = "";
      });
    },
    text(chunk) {
      if (currentHref && currentText.length < 300) {
        currentText += chunk.text;
      }
    },
  });

  // Consume the transformed stream without buffering the full body in memory
  const transformed = rewriter.transform(response);
  if (transformed.body) {
    const reader = transformed.body.getReader();
    while (true) {
      const { done } = await reader.read();
      if (done) break;
    }
  }

  const now = new Date().toISOString();
  const alerts: AlertCandidate[] = [];
  for (const [postId, item] of collected.entries()) {
    const { category, severity } = classifyVietnameseHeadline(item.title);
    alerts.push({
      id: `nchmf:${postId}`,
      source: "NCHMF",
      category,
      severity,
      title: item.title,
      region_or_location: extractRegionHint(item.title),
      raw_summary: `Bản tin chính thức từ Trung tâm Dự báo KTTV Quốc gia (NCHMF): ${item.title}`,
      source_url: item.href,
      lat: null,
      lon: null,
      detected_at: now,
    });
    if (alerts.length >= 12) break;
  }

  return alerts;
}

interface GdacsFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    eventtype?: string;
    eventid?: number;
    episodeid?: number;
    name?: string;
    description?: string;
    htmldescription?: string;
    alertlevel?: string;
    fromdate?: string;
    todate?: string;
    country?: string;
    url?: { report?: string };
  };
}

/**
 * Fetches UN/EC GDACS natural disaster alerts for Vietnam (Cyclones, Floods, Earthquakes, etc.)
 */
export async function fetchGdacsAlerts(): Promise<AlertCandidate[]> {
  const url =
    "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ;TC;FL;WF;DR&alertlevel=Green;Orange;Red&country=Vietnam";
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (response.status === 204) return [];
  if (!response.ok) {
    throw new Error(`GDACS returned HTTP ${response.status}`);
  }

  const data = (await response.json()) as { features?: GdacsFeature[] };
  const features = data.features ?? [];
  const cutoffMs = Date.now() - 14 * 24 * 60 * 60 * 1000; // last 14 days

  const typeMap: Record<string, AlertCategory> = {
    TC: "STORM",
    FL: "FLOOD",
    EQ: "EARTHQUAKE",
    DR: "EXTREME_HEAT",
    WF: "OTHER",
  };

  const levelMap: Record<string, AlertSeverity> = {
    Red: "CRITICAL",
    Orange: "HIGH",
    Green: "MODERATE",
  };

  const alerts: AlertCandidate[] = [];
  for (const feature of features) {
    const p = feature.properties;
    if (!p?.eventid || !p.eventtype) continue;

    const latestDateStr = p.todate ?? p.fromdate;
    if (latestDateStr) {
      const ts = Date.parse(latestDateStr);
      if (!Number.isNaN(ts) && ts < cutoffMs) continue;
    }

    const coords = feature.geometry?.coordinates;
    const lon = coords ? coords[0] : null;
    const lat = coords ? coords[1] : null;
    const level = p.alertlevel ?? "Green";
    const category = typeMap[p.eventtype] ?? "OTHER";
    const severity = levelMap[level] ?? "MODERATE";

    alerts.push({
      id: `gdacs:${p.eventtype}:${p.eventid}:${p.episodeid ?? 1}`,
      source: "GDACS",
      category,
      severity,
      title: `[GDACS ${level}] ${p.name ?? p.description ?? `${p.eventtype} #${p.eventid}`}`,
      region_or_location: p.country || "Việt Nam",
      raw_summary: `${p.description ?? p.name ?? ""} (${p.fromdate ?? ""} -> ${p.todate ?? ""}). Mức cảnh báo GDACS: ${level}.`,
      source_url: p.url?.report ?? `https://www.gdacs.org/report.aspx?eventid=${p.eventid}&eventtype=${p.eventtype}`,
      lat,
      lon,
      detected_at: p.todate ? new Date(p.todate).toISOString() : new Date().toISOString(),
    });
  }

  return alerts.slice(0, 10);
}

interface UsgsFeature {
  id: string;
  geometry?: { coordinates?: [number, number, number] };
  properties?: {
    mag?: number;
    place?: string;
    time?: number;
    url?: string;
    title?: string;
  };
}

/**
 * Fetches recent earthquakes (M >= 3.5) in Vietnam & East Sea bounding box from USGS.
 */
export async function fetchUsgsEarthquakes(): Promise<AlertCandidate[]> {
  const startTime = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const url = `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&minlatitude=7&maxlatitude=24.5&minlongitude=101.5&maxlongitude=117.5&minmagnitude=3.5&starttime=${encodeURIComponent(startTime)}&limit=10`;
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`USGS returned HTTP ${response.status}`);
  }

  const data = (await response.json()) as { features?: UsgsFeature[] };
  const alerts: AlertCandidate[] = [];

  for (const f of data.features ?? []) {
    const p = f.properties;
    if (!p) continue;
    const mag = p.mag ?? 0;
    const severity: AlertSeverity =
      mag >= 6.0 ? "CRITICAL" : mag >= 5.0 ? "HIGH" : mag >= 4.2 ? "MODERATE" : "INFO";
    const coords = f.geometry?.coordinates;
    const depthKm = coords?.[2] != null ? `${coords[2].toFixed(1)} km` : "không rõ";

    alerts.push({
      id: `usgs:${f.id}`,
      source: "USGS",
      category: "EARTHQUAKE",
      severity,
      title: `Động đất M${mag.toFixed(1)} — ${p.place ?? "Khu vực Việt Nam / Biển Đông"}`,
      region_or_location: p.place ?? "Việt Nam / Biển Đông",
      raw_summary: `USGS ghi nhận trận động đất mạnh ${mag.toFixed(1)} độ Richter, độ sâu tâm chấn ${depthKm}, vị trí: ${p.place ?? "lân cận Việt Nam"}.`,
      source_url: p.url ?? null,
      lat: coords ? coords[1] : null,
      lon: coords ? coords[0] : null,
      detected_at: p.time ? new Date(p.time).toISOString() : new Date().toISOString(),
    });
  }

  return alerts;
}

interface OpenMeteoForecastResponse {
  current?: {
    temperature_2m?: number;
    apparent_temperature?: number;
    relative_humidity_2m?: number;
    precipitation?: number;
    rain?: number;
    weather_code?: number;
    wind_speed_10m?: number;
    wind_gusts_10m?: number;
  };
  daily?: {
    time?: string[];
    weather_code?: number[];
    temperature_2m_max?: number[];
    temperature_2m_min?: number[];
    precipitation_sum?: number[];
    wind_gusts_10m_max?: number[];
  };
}

interface OpenMeteoAqiResponse {
  current?: {
    us_aqi?: number;
    pm2_5?: number;
    uv_index?: number;
  };
}

interface OpenMeteoFloodResponse {
  daily?: {
    river_discharge?: Array<number | null>;
    river_discharge_max?: Array<number | null>;
  };
}

/**
 * Fetches current weather, 3-day forecast, Air Quality (US AQI), and River Discharge (Flood API)
 * for a single monitored Vietnam location, and evaluates local threshold alerts.
 */
export async function fetchLocationWeatherAndAlerts(
  loc: MonitoredLocation,
): Promise<{ snapshot: LocationWeatherSnapshot; alerts: AlertCandidate[] }> {
  const weatherUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}` +
    `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,rain,weather_code,wind_speed_10m,wind_gusts_10m` +
    `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_gusts_10m_max` +
    `&timezone=Asia%2FBangkok&forecast_days=3`;

  const aqiUrl =
    `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${loc.lat}&longitude=${loc.lon}` +
    `&current=us_aqi,pm2_5,uv_index`;

  const floodUrl =
    `https://flood-api.open-meteo.com/v1/flood?latitude=${loc.lat}&longitude=${loc.lon}` +
    `&daily=river_discharge,river_discharge_max&forecast_days=3`;

  const [weatherRes, aqiRes, floodRes] = await Promise.all([
    fetch(weatherUrl, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
    fetch(aqiUrl, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }).catch(() => null),
    fetch(floodUrl, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }).catch(() => null),
  ]);

  if (!weatherRes.ok) {
    throw new Error(`Open-Meteo Weather for ${loc.name} returned HTTP ${weatherRes.status}`);
  }

  const weatherData = (await weatherRes.json()) as OpenMeteoForecastResponse;
  const aqiData = aqiRes?.ok ? ((await aqiRes.json()) as OpenMeteoAqiResponse) : null;
  const floodData = floodRes?.ok ? ((await floodRes.json()) as OpenMeteoFloodResponse) : null;

  const cur = weatherData.current ?? {};
  const daily = weatherData.daily ?? {};
  const dates = daily.time ?? [];
  const dailyForecast = dates.map((date, idx) => {
    const code = daily.weather_code?.[idx] ?? 0;
    return {
      date,
      weather_code: code,
      weather_label: decodeWmoCode(code),
      temp_max_c: daily.temperature_2m_max?.[idx] ?? 0,
      temp_min_c: daily.temperature_2m_min?.[idx] ?? 0,
      precipitation_sum_mm: daily.precipitation_sum?.[idx] ?? 0,
      wind_gusts_max_kmh: daily.wind_gusts_10m_max?.[idx] ?? 0,
    };
  });

  const weatherCode = cur.weather_code ?? 0;
  const nowIso = new Date().toISOString();
  const todayKey = nowIso.slice(0, 10);

  const snapshot: LocationWeatherSnapshot = {
    temperature_c: cur.temperature_2m ?? 0,
    apparent_temperature_c: cur.apparent_temperature ?? cur.temperature_2m ?? 0,
    humidity_pct: cur.relative_humidity_2m ?? 0,
    precipitation_mm: cur.precipitation ?? 0,
    rain_mm: cur.rain ?? 0,
    weather_code: weatherCode,
    weather_label: decodeWmoCode(weatherCode),
    wind_speed_kmh: cur.wind_speed_10m ?? 0,
    wind_gusts_kmh: cur.wind_gusts_10m ?? 0,
    us_aqi: aqiData?.current?.us_aqi ?? null,
    pm2_5: aqiData?.current?.pm2_5 ?? null,
    uv_index: aqiData?.current?.uv_index ?? null,
    river_discharge_m3s: floodData?.daily?.river_discharge?.[0] ?? null,
    river_discharge_max_m3s: floodData?.daily?.river_discharge_max?.[0] ?? null,
    daily_forecast: dailyForecast,
    updated_at: nowIso,
  };

  const alerts: AlertCandidate[] = [];
  const todayRainSum = dailyForecast[0]?.precipitation_sum_mm ?? 0;
  const todayMaxGust = dailyForecast[0]?.wind_gusts_max_kmh ?? snapshot.wind_gusts_kmh;

  // Heavy rain or thunderstorm check
  if (
    snapshot.precipitation_mm >= loc.rain_threshold_mm ||
    todayRainSum >= loc.rain_threshold_mm * 2.5 ||
    weatherCode >= 95
  ) {
    const severity: AlertSeverity =
      todayRainSum >= 80 || weatherCode === 99
        ? "HIGH"
        : todayRainSum >= 40 || weatherCode >= 95
          ? "MODERATE"
          : "MODERATE";
    alerts.push({
      id: `weather:${loc.id}:rain:${todayKey}`,
      source: "OPEN_METEO",
      category: "HEAVY_RAIN",
      severity,
      title: `Cảnh báo mưa lớn / dông tại ${loc.name} (${snapshot.weather_label})`,
      region_or_location: loc.name,
      raw_summary: `Tại ${loc.name}: trạng thái ${snapshot.weather_label}, lượng mưa hiện tại ${snapshot.precipitation_mm.toFixed(1)} mm/h, dự báo tổng mưa hôm nay ${todayRainSum.toFixed(1)} mm (ngưỡng: ${loc.rain_threshold_mm} mm).`,
      source_url: `https://open-meteo.com/`,
      lat: loc.lat,
      lon: loc.lon,
      detected_at: nowIso,
    });
  }

  // Strong wind gusts check
  if (snapshot.wind_gusts_kmh >= loc.wind_threshold_kmh || todayMaxGust >= loc.wind_threshold_kmh) {
    const peak = Math.max(snapshot.wind_gusts_kmh, todayMaxGust);
    const severity: AlertSeverity = peak >= 75 ? "HIGH" : "MODERATE";
    alerts.push({
      id: `weather:${loc.id}:wind:${todayKey}`,
      source: "OPEN_METEO",
      category: "STRONG_WIND",
      severity,
      title: `Cảnh báo gió giật mạnh tại ${loc.name} (${peak.toFixed(0)} km/h)`,
      region_or_location: loc.name,
      raw_summary: `Gió hiện tại ${snapshot.wind_speed_kmh.toFixed(1)} km/h, gió giật đạt đỉnh ${peak.toFixed(1)} km/h tại ${loc.name} (vượt ngưỡng ${loc.wind_threshold_kmh} km/h).`,
      source_url: `https://open-meteo.com/`,
      lat: loc.lat,
      lon: loc.lon,
      detected_at: nowIso,
    });
  }

  // Extreme heat check
  const maxTemp = Math.max(snapshot.temperature_c, dailyForecast[0]?.temp_max_c ?? snapshot.temperature_c);
  if (maxTemp >= loc.temp_high_c) {
    alerts.push({
      id: `weather:${loc.id}:heat:${todayKey}`,
      source: "OPEN_METEO",
      category: "EXTREME_HEAT",
      severity: maxTemp >= 40 ? "HIGH" : "MODERATE",
      title: `Cảnh báo nắng nóng tại ${loc.name} (${maxTemp.toFixed(1)}°C)`,
      region_or_location: loc.name,
      raw_summary: `Nhiệt độ cao nhất tại ${loc.name} đạt ${maxTemp.toFixed(1)}°C (cảm giác thực tế ${snapshot.apparent_temperature_c.toFixed(1)}°C), vượt ngưỡng ${loc.temp_high_c}°C.`,
      source_url: `https://open-meteo.com/`,
      lat: loc.lat,
      lon: loc.lon,
      detected_at: nowIso,
    });
  }

  // Cold surge check
  const minTemp = Math.min(snapshot.temperature_c, dailyForecast[0]?.temp_min_c ?? snapshot.temperature_c);
  if (minTemp <= loc.temp_low_c) {
    alerts.push({
      id: `weather:${loc.id}:cold:${todayKey}`,
      source: "OPEN_METEO",
      category: "COLD_SURGE",
      severity: minTemp <= 8 ? "HIGH" : "MODERATE",
      title: `Cảnh báo rét đậm tại ${loc.name} (${minTemp.toFixed(1)}°C)`,
      region_or_location: loc.name,
      raw_summary: `Nhiệt độ thấp nhất tại ${loc.name} xuống ${minTemp.toFixed(1)}°C (ngưỡng cảnh báo <= ${loc.temp_low_c}°C).`,
      source_url: `https://open-meteo.com/`,
      lat: loc.lat,
      lon: loc.lon,
      detected_at: nowIso,
    });
  }

  // Air quality (US AQI) check
  if (snapshot.us_aqi !== null && snapshot.us_aqi >= loc.aqi_threshold) {
    alerts.push({
      id: `weather:${loc.id}:aqi:${todayKey}`,
      source: "OPEN_METEO",
      category: "AIR_QUALITY",
      severity: snapshot.us_aqi >= 200 ? "HIGH" : "MODERATE",
      title: `Cảnh báo không khí ô nhiễm tại ${loc.name} (AQI ${Math.round(snapshot.us_aqi)})`,
      region_or_location: loc.name,
      raw_summary: `Chỉ số US AQI tại ${loc.name} đạt ${Math.round(snapshot.us_aqi)}, bụi mịn PM2.5: ${snapshot.pm2_5?.toFixed(1) ?? "N/A"} µg/m³ (vượt ngưỡng AQI ${loc.aqi_threshold}).`,
      source_url: `https://open-meteo.com/`,
      lat: loc.lat,
      lon: loc.lon,
      detected_at: nowIso,
    });
  }

  return { snapshot, alerts };
}
