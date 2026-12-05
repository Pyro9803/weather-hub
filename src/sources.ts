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
    0: "Clear sky",
    1: "Mainly clear",
    2: "Partly cloudy",
    3: "Overcast",
    45: "Fog",
    48: "Depositing rime fog",
    51: "Light drizzle",
    53: "Moderate drizzle",
    55: "Dense drizzle",
    61: "Slight rain",
    63: "Moderate rain",
    65: "Heavy rain",
    71: "Slight snow",
    73: "Moderate snow",
    75: "Heavy snow",
    80: "Slight rain showers",
    81: "Moderate rain showers",
    82: "Violent rain showers",
    95: "Thunderstorm",
    96: "Thunderstorm with slight hail",
    99: "Thunderstorm with heavy hail",
  };
  return map[code] ?? `Weather code ${code}`;
}

function classifyNchmfHeadline(text: string): {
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

function extractVietnamRegionHint(title: string): string {
  const regionMap: Array<[string, string]> = [
    ["bắc bộ", "Northern Vietnam"],
    ["trung bộ", "Central Vietnam"],
    ["nam bộ", "Southern Vietnam"],
    ["tây nguyên", "Central Highlands, Vietnam"],
    ["biển đông", "South China Sea"],
    ["hà nội", "Hanoi, Vietnam"],
    ["hải phòng", "Hai Phong, Vietnam"],
    ["quảng ninh", "Quang Ninh, Vietnam"],
    ["thanh hóa", "Thanh Hoa, Vietnam"],
    ["nghệ an", "Nghe An, Vietnam"],
    ["hà tĩnh", "Ha Tinh, Vietnam"],
    ["quảng trị", "Quang Tri, Vietnam"],
    ["huế", "Hue, Vietnam"],
    ["đà nẵng", "Da Nang, Vietnam"],
    ["quảng ngãi", "Quang Ngai, Vietnam"],
    ["gia lai", "Gia Lai, Vietnam"],
    ["đắk lắk", "Dak Lak, Vietnam"],
    ["khánh hòa", "Khanh Hoa, Vietnam"],
    ["lâm đồng", "Lam Dong, Vietnam"],
    ["hồ chí minh", "Ho Chi Minh City, Vietnam"],
    ["cần thơ", "Can Tho, Vietnam"],
    ["cà mau", "Ca Mau, Vietnam"],
  ];
  const lower = title.toLowerCase();
  const matched = regionMap
    .filter(([pattern]) => lower.includes(pattern))
    .map(([, label]) => label);
  return matched.length > 0 ? matched.slice(0, 3).join(", ") : "Vietnam";
}

function isNchmfHazardHeadline(href: string, title: string): boolean {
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
 * Fetches official advisories from Vietnam's NCHMF (nchmf.gov.vn/kttv/)
 * using streaming HTMLRewriter so the full HTML response is never buffered in memory.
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
          if (cleanTitle.length >= 12 && isNchmfHazardHeadline(currentHref, cleanTitle)) {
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
    const { category, severity } = classifyNchmfHeadline(item.title);
    alerts.push({
      id: `nchmf:${postId}`,
      source: "NCHMF",
      category,
      severity,
      title: item.title,
      region_or_location: extractVietnamRegionHint(item.title),
      raw_summary: `Official bulletin from Vietnam National Center for Hydro-Meteorological Forecasting (NCHMF): ${item.title}`,
      source_url: item.href,
      lat: null,
      lon: null,
      detected_at: now,
    });
    if (alerts.length >= 10) break;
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
    alertlevel?: string;
    fromdate?: string;
    todate?: string;
    country?: string;
    url?: { report?: string };
  };
}

/**
 * Fetches recent global (Orange/Red) and regional (Vietnam) disaster events from GDACS.
 */
export async function fetchGdacsAlerts(): Promise<AlertCandidate[]> {
  const urls = [
    "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ;TC;FL;WF;DR&alertlevel=Orange;Red",
    "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ;TC;FL;WF;DR&alertlevel=Green;Orange;Red&country=Vietnam",
  ];

  const responses = await Promise.allSettled(
    urls.map((u) =>
      fetch(u, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    ),
  );

  const cutoffMs = Date.now() - 14 * 24 * 60 * 60 * 1000;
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

  const seen = new Set<string>();
  const alerts: AlertCandidate[] = [];

  for (const settled of responses) {
    if (settled.status !== "fulfilled") continue;
    const res = settled.value;
    if (res.status === 204 || !res.ok) continue;

    const data = (await res.json()) as { features?: GdacsFeature[] };
    for (const feature of data.features ?? []) {
      const p = feature.properties;
      if (!p?.eventid || !p.eventtype) continue;

      const latestDateStr = p.todate ?? p.fromdate;
      if (latestDateStr) {
        const ts = Date.parse(latestDateStr);
        if (!Number.isNaN(ts) && ts < cutoffMs) continue;
      }

      const id = `gdacs:${p.eventtype}:${p.eventid}:${p.episodeid ?? 1}`;
      if (seen.has(id)) continue;
      seen.add(id);

      const coords = feature.geometry?.coordinates;
      const level = p.alertlevel ?? "Green";
      const category = typeMap[p.eventtype] ?? "OTHER";
      const severity = levelMap[level] ?? "MODERATE";

      alerts.push({
        id,
        source: "GDACS",
        category,
        severity,
        title: `[GDACS ${level}] ${p.name ?? p.description ?? `${p.eventtype} #${p.eventid}`}`,
        region_or_location: p.country || "Global",
        raw_summary: `${p.description ?? p.name ?? ""} (${p.fromdate ?? "N/A"} to ${p.todate ?? "N/A"}). GDACS alert level: ${level}.`,
        source_url:
          p.url?.report ??
          `https://www.gdacs.org/report.aspx?eventid=${p.eventid}&eventtype=${p.eventtype}`,
        lat: coords ? coords[1] : null,
        lon: coords ? coords[0] : null,
        detected_at: p.todate ? new Date(p.todate).toISOString() : new Date().toISOString(),
      });
    }
  }

  return alerts.slice(0, 12);
}

interface UsgsFeature {
  id: string;
  geometry?: { coordinates?: [number, number, number] };
  properties?: {
    mag?: number;
    place?: string;
    time?: number;
    url?: string;
  };
}

/**
 * Fetches significant recent earthquakes (M >= 5.0 globally) from USGS.
 */
export async function fetchUsgsEarthquakes(): Promise<AlertCandidate[]> {
  const startTime = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const url = `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&minmagnitude=5.0&starttime=${encodeURIComponent(startTime)}&orderby=time&limit=8`;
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
      mag >= 6.5 ? "CRITICAL" : mag >= 5.5 ? "HIGH" : "MODERATE";
    const coords = f.geometry?.coordinates;
    const depthKm = coords?.[2] != null ? `${coords[2].toFixed(1)} km` : "unknown";

    alerts.push({
      id: `usgs:${f.id}`,
      source: "USGS",
      category: "EARTHQUAKE",
      severity,
      title: `M${mag.toFixed(1)} Earthquake — ${p.place ?? "Unknown region"}`,
      region_or_location: p.place ?? "Global",
      raw_summary: `USGS recorded a magnitude ${mag.toFixed(1)} earthquake at a depth of ${depthKm} near ${p.place ?? "an undisclosed location"}.`,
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
    precipitation_probability_max?: Array<number | null>;
    uv_index_max?: Array<number | null>;
    apparent_temperature_max?: Array<number | null>;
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

type LocationWeatherResult = { snapshot: LocationWeatherSnapshot; alerts: AlertCandidate[] };

function buildLocationWeatherResult(
  loc: MonitoredLocation,
  weatherData: OpenMeteoForecastResponse,
  aqiData: OpenMeteoAqiResponse | null,
  floodData: OpenMeteoFloodResponse | null,
): LocationWeatherResult {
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
      precipitation_probability_max: daily.precipitation_probability_max?.[idx] ?? null,
      uv_index_max: daily.uv_index_max?.[idx] ?? null,
      apparent_temperature_max: daily.apparent_temperature_max?.[idx] ?? null,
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
    river_discharge_daily_m3s: floodData?.daily?.river_discharge?.slice(0, 3) ?? [],
    daily_forecast: dailyForecast,
    updated_at: nowIso,
  };

  const alerts: AlertCandidate[] = [];
  const todayRainSum = dailyForecast[0]?.precipitation_sum_mm ?? 0;
  const todayMaxGust = dailyForecast[0]?.wind_gusts_max_kmh ?? snapshot.wind_gusts_kmh;

  if (
    snapshot.precipitation_mm >= loc.rain_threshold_mm ||
    todayRainSum >= loc.rain_threshold_mm * 2.5 ||
    weatherCode >= 95
  ) {
    const severity: AlertSeverity =
      todayRainSum >= 80 || weatherCode === 99 ? "HIGH" : "MODERATE";
    alerts.push({
      id: `weather:${loc.id}:rain:${todayKey}`,
      source: "OPEN_METEO",
      category: "HEAVY_RAIN",
      severity,
      title: `Heavy Rain / Thunderstorm Advisory in ${loc.name} (${snapshot.weather_label})`,
      region_or_location: loc.name,
      raw_summary: `Current condition in ${loc.name}: ${snapshot.weather_label}. Current rainfall is ${snapshot.precipitation_mm.toFixed(1)} mm/h with a daily forecast total of ${todayRainSum.toFixed(1)} mm (threshold: ${loc.rain_threshold_mm} mm/h).`,
      source_url: "https://open-meteo.com/",
      lat: loc.lat,
      lon: loc.lon,
      detected_at: nowIso,
    });
  }

  if (snapshot.wind_gusts_kmh >= loc.wind_threshold_kmh || todayMaxGust >= loc.wind_threshold_kmh) {
    const peak = Math.max(snapshot.wind_gusts_kmh, todayMaxGust);
    const severity: AlertSeverity = peak >= 75 ? "HIGH" : "MODERATE";
    alerts.push({
      id: `weather:${loc.id}:wind:${todayKey}`,
      source: "OPEN_METEO",
      category: "STRONG_WIND",
      severity,
      title: `Strong Wind Gusts in ${loc.name} (${peak.toFixed(0)} km/h)`,
      region_or_location: loc.name,
      raw_summary: `Wind speed is ${snapshot.wind_speed_kmh.toFixed(1)} km/h with gusts peaking at ${peak.toFixed(1)} km/h in ${loc.name} (threshold: ${loc.wind_threshold_kmh} km/h).`,
      source_url: "https://open-meteo.com/",
      lat: loc.lat,
      lon: loc.lon,
      detected_at: nowIso,
    });
  }

  const maxTemp = Math.max(snapshot.temperature_c, dailyForecast[0]?.temp_max_c ?? snapshot.temperature_c);
  if (maxTemp >= loc.temp_high_c) {
    alerts.push({
      id: `weather:${loc.id}:heat:${todayKey}`,
      source: "OPEN_METEO",
      category: "EXTREME_HEAT",
      severity: maxTemp >= 40 ? "HIGH" : "MODERATE",
      title: `Extreme Heat Advisory in ${loc.name} (${maxTemp.toFixed(1)}°C)`,
      region_or_location: loc.name,
      raw_summary: `Peak temperature in ${loc.name} reached ${maxTemp.toFixed(1)}°C (feels like ${snapshot.apparent_temperature_c.toFixed(1)}°C), exceeding the ${loc.temp_high_c}°C threshold.`,
      source_url: "https://open-meteo.com/",
      lat: loc.lat,
      lon: loc.lon,
      detected_at: nowIso,
    });
  }

  const minTemp = Math.min(snapshot.temperature_c, dailyForecast[0]?.temp_min_c ?? snapshot.temperature_c);
  if (minTemp <= loc.temp_low_c) {
    alerts.push({
      id: `weather:${loc.id}:cold:${todayKey}`,
      source: "OPEN_METEO",
      category: "COLD_SURGE",
      severity: minTemp <= 8 ? "HIGH" : "MODERATE",
      title: `Cold Wave Advisory in ${loc.name} (${minTemp.toFixed(1)}°C)`,
      region_or_location: loc.name,
      raw_summary: `Minimum temperature in ${loc.name} dropped to ${minTemp.toFixed(1)}°C (threshold <= ${loc.temp_low_c}°C).`,
      source_url: "https://open-meteo.com/",
      lat: loc.lat,
      lon: loc.lon,
      detected_at: nowIso,
    });
  }

  if (snapshot.us_aqi !== null && snapshot.us_aqi >= loc.aqi_threshold) {
    alerts.push({
      id: `weather:${loc.id}:aqi:${todayKey}`,
      source: "OPEN_METEO",
      category: "AIR_QUALITY",
      severity: snapshot.us_aqi >= 200 ? "HIGH" : "MODERATE",
      title: `Poor Air Quality in ${loc.name} (US AQI ${Math.round(snapshot.us_aqi)})`,
      region_or_location: loc.name,
      raw_summary: `US AQI in ${loc.name} reached ${Math.round(snapshot.us_aqi)} with PM2.5 at ${snapshot.pm2_5?.toFixed(1) ?? "N/A"} µg/m³ (threshold: AQI ${loc.aqi_threshold}).`,
      source_url: "https://open-meteo.com/",
      lat: loc.lat,
      lon: loc.lon,
      detected_at: nowIso,
    });
  }

  return { snapshot, alerts };
}

function openMeteoUrls(latitude: string, longitude: string) {
  return {
    weather:
      `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}` +
      `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,rain,weather_code,wind_speed_10m,wind_gusts_10m` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,precipitation_sum,precipitation_probability_max,uv_index_max,wind_gusts_10m_max` +
      `&timezone=auto&forecast_days=3`,
    aqi:
      `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${latitude}&longitude=${longitude}` +
      `&current=us_aqi,pm2_5,uv_index`,
    flood:
      `https://flood-api.open-meteo.com/v1/flood?latitude=${latitude}&longitude=${longitude}` +
      `&daily=river_discharge,river_discharge_max&forecast_days=3`,
  };
}

async function fetchOpenMeteoResponses(latitude: string, longitude: string) {
  const urls = openMeteoUrls(latitude, longitude);
  const [weatherRes, aqiRes, floodRes] = await Promise.all([
    fetch(urls.weather, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
    fetch(urls.aqi, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }).catch(() => null),
    fetch(urls.flood, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }).catch(() => null),
  ]);
  if (!weatherRes.ok) {
    throw new Error(`Open-Meteo Weather returned HTTP ${weatherRes.status}`);
  }
  return { weatherRes, aqiRes, floodRes };
}

/**
 * Fetches current weather, 3-day forecast, Air Quality (US AQI), and River Discharge (Flood API)
 * for a single monitored location, and evaluates local threshold events.
 */
export async function fetchLocationWeatherAndAlerts(
  loc: MonitoredLocation,
): Promise<LocationWeatherResult> {
  const { weatherRes, aqiRes, floodRes } = await fetchOpenMeteoResponses(String(loc.lat), String(loc.lon));
  const weatherData = (await weatherRes.json()) as OpenMeteoForecastResponse;
  const aqiData = aqiRes?.ok ? ((await aqiRes.json()) as OpenMeteoAqiResponse) : null;
  const floodData = floodRes?.ok ? ((await floodRes.json()) as OpenMeteoFloodResponse) : null;
  return buildLocationWeatherResult(loc, weatherData, aqiData, floodData);
}

export type LocationWeatherBatchResult = LocationWeatherResult & { location: MonitoredLocation };

function responseList<T>(payload: T | T[]): T[] {
  return Array.isArray(payload) ? payload : [payload];
}

/**
 * Open-Meteo accepts comma-separated coordinates and returns one payload per
 * location. Batching cuts external subrequests from 3 per city to 3 per scan,
 * which keeps larger dashboards comfortably inside the Workers Free subrequest cap.
 */
export async function fetchLocationsWeatherAndAlertsBatch(
  locations: MonitoredLocation[],
): Promise<LocationWeatherBatchResult[]> {
  if (locations.length === 0) return [];
  if (locations.length === 1) {
    const [loc] = locations;
    return [{ location: loc, ...(await fetchLocationWeatherAndAlerts(loc)) }];
  }

  const latitude = locations.map((loc) => loc.lat).join(",");
  const longitude = locations.map((loc) => loc.lon).join(",");
  const { weatherRes, aqiRes, floodRes } = await fetchOpenMeteoResponses(latitude, longitude);
  const weatherList = responseList(
    (await weatherRes.json()) as OpenMeteoForecastResponse | OpenMeteoForecastResponse[],
  );
  const aqiList = aqiRes?.ok
    ? responseList((await aqiRes.json()) as OpenMeteoAqiResponse | OpenMeteoAqiResponse[])
    : [];
  const floodList = floodRes?.ok
    ? responseList((await floodRes.json()) as OpenMeteoFloodResponse | OpenMeteoFloodResponse[])
    : [];

  if (weatherList.length !== locations.length) {
    throw new Error(`Open-Meteo Weather returned ${weatherList.length} payloads for ${locations.length} locations`);
  }

  return locations.map((loc, index) => ({
    location: loc,
    ...buildLocationWeatherResult(
      loc,
      weatherList[index],
      aqiList[index] ?? null,
      floodList[index] ?? null,
    ),
  }));
}
