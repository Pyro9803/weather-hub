// Browser key, visible to visitors. Get one at https://carto.com/basemaps/apikey/
const CARTO_KEY = window.CARTO_KEY;

const state = {
  locations: [],
  alerts: [],
  runs: [],
  settings: null,
  telegramStatus: null,
  map: null,
  mapPromise: null,
  markersLayer: null,
  scanning: false,
};

// Display labels for Vietnamese web UI
const CATEGORY_LABELS = {
  STORM: "Bão / ATNĐ",
  FLOOD: "Lũ / Ngập",
  LANDSLIDE: "Lũ quét / Sạt lở",
  EARTHQUAKE: "Động đất",
  HEAVY_RAIN: "Mưa lớn / Dông",
  EXTREME_HEAT: "Nắng nóng",
  COLD_SURGE: "Rét đậm",
  STRONG_WIND: "Gió mạnh",
  AIR_QUALITY: "Không khí kém",
  OTHER: "Bản tin",
};

const SEVERITY_LABELS = {
  CRITICAL: "Khẩn cấp",
  HIGH: "Nguy hiểm",
  MODERATE: "Cảnh báo",
  INFO: "Thông tin",
};

// Same values as the severity variables in styles.css
const SEVERITY_COLORS = {
  CRITICAL: "#b3141c",
  HIGH: "#b84a00",
  MODERATE: "#8a6500",
  INFO: "#5b6570",
};

const WMO_LABELS_VI = {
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
  73: "Tuyết vừa",
  75: "Tuyết dày",
  80: "Mưa rào nhẹ",
  81: "Mưa rào vừa",
  82: "Mưa rào rất to",
  95: "Dông kèm mưa",
  96: "Dông kèm mưa đá nhẹ",
  99: "Dông mạnh kèm mưa đá",
};

// Meteocons file names, keyed by WMO code
const WMO_ICONS = {
  0: "clear-day",
  1: "mostly-clear-day",
  2: "partly-cloudy-day",
  3: "overcast",
  45: "fog",
  48: "fog",
  51: "drizzle",
  53: "drizzle",
  55: "drizzle",
  61: "rain",
  63: "rain",
  65: "extreme-rain",
  71: "snow",
  73: "snow",
  75: "snow",
  80: "rain",
  81: "rain",
  82: "extreme-rain",
  95: "thunderstorms-rain",
  96: "thunderstorms-hail",
  99: "thunderstorms-hail",
};

function weatherIcon(code, fallback) {
  const label = escapeHtml(getWeatherLabel(code, fallback));
  const file = WMO_ICONS[code] ?? "cloudy";
  return `<img src="https://cdn.jsdelivr.net/npm/@meteocons/svg-static@0.1.0/monochrome/${file}.svg" alt="${label}" title="${label}" />`;
}

function getWeatherLabel(code, fallback) {
  return WMO_LABELS_VI[code] ?? fallback ?? `Mã ${code}`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function loadScriptOnce(src) {
  loadScriptOnce.cache ??= new Map();
  if (!loadScriptOnce.cache.has(src)) {
    loadScriptOnce.cache.set(
      src,
      new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = src;
        script.crossOrigin = "";
        script.onload = resolve;
        script.onerror = () => {
          loadScriptOnce.cache.delete(src);
          reject(new Error("Không tải được thư viện biểu đồ"));
        };
        document.head.append(script);
      }),
    );
  }
  return loadScriptOnce.cache.get(src);
}

function formatTimestamp(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
      day: "2-digit",
      month: "2-digit",
    });
  } catch {
    return iso;
  }
}

function showToast(message, type = "info") {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.className = type;
  // An open modal dialog makes everything outside it inert, including live regions.
  (document.querySelector("dialog[open]") ?? document.body).append(el);
  el.hidden = false;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    el.hidden = true;
  }, 5000);
}

async function initMap() {
  if (state.map) return;
  state.mapPromise ??= (async () => {
    if (typeof L === "undefined") {
      try {
        await loadScriptOnce("https://unpkg.com/leaflet@1.9.4/dist/leaflet.js");
      } catch {
        state.mapPromise = null;
        showToast("Không tải được bản đồ nền.", "error");
        return;
      }
    }
    state.map = L.map("vn-map", {
      center: [16.5, 106.5],
      zoom: 5,
      minZoom: 2,
      worldCopyJump: true,
      scrollWheelZoom: false,
      // One finger scrolls the page; two fingers pan and zoom the map.
      dragging: !matchMedia("(pointer: coarse)").matches,
    });
    L.tileLayer(
      `https://basemaps.cartocdn.com/rastertiles/light_all/{z}/{x}/{y}{r}.png?key=${CARTO_KEY}`,
      { attribution: "&copy; OpenStreetMap contributors, &copy; CARTO", maxZoom: 18 },
    ).addTo(state.map);
    state.markersLayer = L.layerGroup().addTo(state.map);
  })();
  await state.mapPromise;
}

async function renderMap() {
  await initMap();
  if (!state.markersLayer) return;
  state.markersLayer.clearLayers();

  const alertByCity = new Map();
  for (const alert of state.alerts) {
    if (alert.source === "OPEN_METEO") {
      const prev = alertByCity.get(alert.region_or_location);
      if (!prev || alert.severity === "CRITICAL" || alert.severity === "HIGH") {
        alertByCity.set(alert.region_or_location, alert.severity);
      }
    }
  }

  for (const loc of state.locations.filter((l) => l.enabled)) {
    const sev = alertByCity.get(loc.name);
    const color = SEVERITY_COLORS[sev] ?? "#14536b";

    const w = loc.weather;
    const popupHtml = w
      ? `<b>${escapeHtml(loc.name)}</b><br/>${w.temperature_c.toFixed(1)}°C, ${escapeHtml(getWeatherLabel(w.weather_code, w.weather_label))}<br/>Độ ẩm ${w.humidity_pct}%, gió giật ${w.wind_gusts_kmh.toFixed(0)} km/h<br/>US AQI ${w.us_aqi ?? "không có"}`
      : `<b>${escapeHtml(loc.name)}</b><br/>Chưa có dữ liệu thời tiết`;

    L.circleMarker([loc.lat, loc.lon], {
      radius: 8,
      fillColor: color,
      color: "#ffffff",
      weight: 2,
      fillOpacity: 0.9,
    })
      .bindPopup(popupHtml)
      .addTo(state.markersLayer);
  }

  for (const alert of state.alerts) {
    if (alert.lat == null || alert.lon == null || alert.source === "OPEN_METEO" || isRegionalDrought(alert)) continue;
    const color = SEVERITY_COLORS[alert.severity];

    L.circleMarker([alert.lat, alert.lon], {
      radius: 10,
      fillColor: color,
      color,
      weight: 2,
      fillOpacity: 0.35,
    })
      .bindPopup(`<b>${escapeHtml(displayTitle(alert))}</b><br/>${escapeHtml(alert.ai_summary || alert.raw_summary || "")}`)
      .addTo(state.markersLayer);
  }
}

function renderSummary() {
  const urgent = state.alerts.filter((a) => a.severity === "CRITICAL" || a.severity === "HIGH").length;
  document.getElementById("status-summary").textContent =
    `${state.alerts.length} bản tin gần nhất, ${urgent} ở mức nguy hiểm hoặc khẩn cấp`;
}

function renderExpertInsights() {
  const box = document.getElementById("expert-insights");
  const locations = state.locations.filter((l) => l.enabled && l.weather);
  if (!locations.length) {
    box.innerHTML = '<article class="insight-card"><h3>Chưa đủ dữ liệu</h3><p>Thêm hoặc bật một địa điểm để nhận nhận định chuyên gia.</p></article>';
    return;
  }

  const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  const toneRank = { critical: 4, watch: 3, info: 2, good: 1 };
  const entries = locations.flatMap((loc) =>
    (loc.weather.daily_forecast ?? []).slice(0, 3).map((day, index) => ({ loc, day, index })),
  );
  const when = ["hôm nay", "ngày mai", "ngày kia"];
  const insights = [];

  const severeCutoff = Date.now() - 48 * 3600 * 1000;
  const severeLocal = state.alerts.filter((a) => {
    const ts = Date.parse(a.detected_at ?? "");
    return isLocalAlert(a) &&
      (a.severity === "CRITICAL" || a.severity === "HIGH") &&
      Number.isFinite(ts) && ts >= severeCutoff;
  });
  if (severeLocal.length) {
    insights.push({
      tone: "critical",
      label: "Cảnh báo",
      title: `${severeLocal.length} bản tin 48 giờ qua cần theo dõi sát`,
      text: "Ưu tiên bản tin chính thức mức nguy hiểm; kiểm tra lộ trình, nguồn điện và phương án liên lạc dự phòng.",
    });
  }

  const rainCandidates = entries.filter(({ day }) => {
    const sum = num(day.precipitation_sum_mm) ?? 0;
    const prob = num(day.precipitation_probability_max);
    return sum >= 50 || (sum >= 16 && (prob == null || prob >= 40));
  }).sort((a, b) => (num(b.day.precipitation_sum_mm) ?? 0) - (num(a.day.precipitation_sum_mm) ?? 0));
  if (rainCandidates.length) {
    const { loc, day, index } = rainCandidates[0];
    const sum = num(day.precipitation_sum_mm) ?? 0;
    const prob = num(day.precipitation_probability_max);
    const rainClass = sum > 100 ? "mưa rất to" : sum >= 50 ? "mưa to" : "mưa vừa";
    const otherLocations = new Set(rainCandidates.map((item) => item.loc.id)).size - 1;
    const others = otherLocations > 0 ? ` ${otherLocations} địa điểm khác cũng có tín hiệu tương tự.` : "";
    insights.push({
      tone: sum >= 50 ? "watch" : "info",
      label: "Mưa",
      title: `${loc.name}: ${rainClass} ${when[index] ?? "sắp tới"}`,
      text: `Dự báo ${sum.toFixed(1)} mm${prob == null ? "" : `, xác suất có mưa tối đa ${Math.round(prob)}%`}. ${sum >= 50 ? "Theo dõi ngập cục bộ, hạn chế đồ đạc dưới tầng thấp và kiểm tra thoát nước." : "Mang áo mưa và theo dõi thêm nếu cường độ tăng."}${others}`,
    });
  }

  const riverCandidates = locations.map((loc) => {
    const series = (loc.weather.river_discharge_daily_m3s ?? []).map(num);
    const current = series[0];
    const future = series.slice(1, 3).filter((v) => v != null);
    const peak = future.length ? Math.max(...future) : null;
    if (current == null || peak == null) return null;
    const rise = peak - current;
    return peak >= Math.max(50, current * 1.4) && rise >= 20 ? { loc, current, peak, rise } : null;
  }).filter(Boolean).sort((a, b) => b.rise - a.rise);
  if (riverCandidates.length) {
    const { loc, current, peak } = riverCandidates[0];
    insights.push({
      tone: "watch",
      label: "Sông",
      title: `${loc.name}: lưu lượng mô hình có xu hướng tăng`,
      text: `Dự báo tăng từ khoảng ${current.toFixed(0)} lên ${peak.toFixed(0)} m³/s trong 1–2 ngày tới. Đây là tín hiệu mô hình, không phải cảnh báo lũ chính thức; theo dõi mưa thượng nguồn và bản tin địa phương.`,
    });
  }

  const heatCandidates = entries.slice().filter(({ day }) => {
    const air = num(day.temp_max_c) ?? -Infinity;
    const feels = num(day.apparent_temperature_max) ?? -Infinity;
    const uv = num(day.uv_index_max) ?? -Infinity;
    return air >= 35 || uv >= 8 || (air >= 32 && feels >= 38);
  }).sort((a, b) =>
    Math.max(num(b.day.temp_max_c) ?? 0, (num(b.day.apparent_temperature_max) ?? 0) * 0.9, (num(b.day.uv_index_max) ?? 0) * 4) -
    Math.max(num(a.day.temp_max_c) ?? 0, (num(a.day.apparent_temperature_max) ?? 0) * 0.9, (num(a.day.uv_index_max) ?? 0) * 4)
  );
  if (heatCandidates.length) {
    const { loc, day, index } = heatCandidates[0];
    const air = num(day.temp_max_c);
    const uv = num(day.uv_index_max);
    const feels = num(day.apparent_temperature_max);
    const isHeat = air != null && air >= 35;
    const isHumidHeat = !isHeat && air != null && feels != null && air >= 32 && feels >= 38;
    insights.push({
      tone: air != null && air >= 37 ? "watch" : "info",
      label: isHeat ? "Nắng nóng" : isHumidHeat ? "Oi nóng" : "UV cao",
      title: isHeat
        ? `${loc.name}: nắng nóng ${air.toFixed(0)}°C ${when[index] ?? "sắp tới"}`
        : isHumidHeat
          ? `${loc.name}: cảm giác oi nóng ${when[index] ?? "sắp tới"}`
          : `${loc.name}: UV rất cao ${when[index] ?? "sắp tới"}`,
      text: `${uv == null ? "Chưa có UV" : `UV đỉnh ${uv.toFixed(1)}`}${air == null ? "" : `, nhiệt độ tối đa ${air.toFixed(1)}°C`}${feels == null ? "" : `, cảm giác như ${feels.toFixed(1)}°C`}. Hạn chế hoạt động 11–15h, bổ sung nước và che chắn cho người già/trẻ nhỏ.`,
    });
  }

  const coldCandidates = entries.filter(({ day }) => (num(day.temp_min_c) ?? Infinity) <= 15)
    .sort((a, b) => (num(a.day.temp_min_c) ?? 99) - (num(b.day.temp_min_c) ?? 99));
  if (coldCandidates.length) {
    const { loc, day, index } = coldCandidates[0];
    const min = num(day.temp_min_c) ?? 15;
    insights.push({
      tone: min <= 13 ? "watch" : "info",
      label: "Rét",
      title: `${loc.name}: ${min <= 13 ? "rét hại" : "rét đậm"} ${when[index] ?? "sắp tới"}`,
      text: `Nhiệt độ thấp nhất khoảng ${min.toFixed(1)}°C. Giữ ấm cho người già, trẻ nhỏ và vật nuôi; chú ý sương muối hoặc mưa nhỏ kèm gió bắc.`,
    });
  }

  const aqiCandidates = locations.filter((loc) => (num(loc.weather.us_aqi) ?? 0) >= 101)
    .sort((a, b) => (num(b.weather.us_aqi) ?? 0) - (num(a.weather.us_aqi) ?? 0));
  if (aqiCandidates.length) {
    const worst = aqiCandidates[0];
    const aqi = Math.round(num(worst.weather.us_aqi) ?? 0);
    const others = aqiCandidates.length > 1 ? ` ${aqiCandidates.length - 1} địa điểm khác cũng xấu.` : "";
    insights.push({
      tone: aqi >= 151 ? "watch" : "info",
      label: "Không khí",
      title: `${worst.name}: AQI ${aqi}`,
      text: `PM2.5 ${worst.weather.pm2_5?.toFixed?.(1) ?? "chưa có"} µg/m³. ${aqi >= 151 ? "Mọi người nên giảm vận động ngoài trời" : "Người nhạy cảm nên giảm vận động ngoài trời"} và cân nhắc khẩu trang lọc bụi mịn.${others}`,
    });
  }

  const windCandidates = locations.map((loc) => {
    const forecastPeak = Math.max(0, ...(loc.weather.daily_forecast ?? []).slice(0, 3).map((d) => num(d.wind_gusts_max_kmh) ?? 0));
    const peak = Math.max(num(loc.weather.wind_gusts_kmh) ?? 0, forecastPeak);
    const threshold = Math.max(50, num(loc.thresholds?.wind_threshold_kmh) ?? 50);
    return peak >= threshold ? { loc, peak } : null;
  }).filter(Boolean).sort((a, b) => b.peak - a.peak);
  if (windCandidates.length) {
    const { loc, peak } = windCandidates[0];
    insights.push({
      tone: peak >= 75 ? "watch" : "info",
      label: "Gió",
      title: `${loc.name}: giật tới ${peak.toFixed(0)} km/h`,
      text: "Gia cố vật dụng ngoài trời, tránh đỗ xe dưới cây lớn/bảng quảng cáo và cẩn thận khi qua cầu hoặc vùng ven biển.",
    });
  }

  if (!insights.length) {
    const missing = locations.some((loc) => loc.weather.us_aqi == null || !(loc.weather.river_discharge_daily_m3s ?? []).length);
    insights.push({
      tone: "good",
      label: "Tổng quan",
      title: "Chưa thấy tín hiệu vượt ngưỡng đáng chú ý",
      text: missing
        ? "Kết luận chỉ dựa trên dữ liệu hiện có; một số nguồn AQI hoặc lưu lượng sông đang thiếu."
        : "Trong dữ liệu mới nhất chưa có tín hiệu mưa to, nắng nóng, rét đậm, gió mạnh hay ô nhiễm vượt ngưỡng.",
    });
  }

  box.innerHTML = insights
    .sort((a, b) => (toneRank[b.tone] ?? 0) - (toneRank[a.tone] ?? 0))
    .slice(0, 4)
    .map((item) => `
    <article class="insight-card ${escapeHtml(item.tone)}">
      <span>${escapeHtml(item.label)}</span>
      <h3>${escapeHtml(item.title)}</h3>
      <p>${escapeHtml(item.text)}</p>
    </article>`).join("");
}

function renderCities() {
  const tbody = document.getElementById("cities-tbody");
  const enabled = state.locations.filter((l) => l.enabled);

  if (enabled.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="8" class="muted">Chưa theo dõi địa điểm nào. Bấm Địa điểm ở góc trên để thêm.</td></tr>';
    return;
  }

  const flag = (text, over) =>
    over ? `<span class="over">${text}<span class="visually-hidden"> (vượt ngưỡng)</span></span>` : text;

  tbody.innerHTML = enabled
    .map((loc) => {
      const w = loc.weather;
      const name = `<td><button class="ghost loc-name" type="button" data-history-id="${escapeHtml(loc.id)}">${escapeHtml(loc.name)}</button><small>${escapeHtml(loc.region)}</small></td>`;
      if (!w) {
        return `<tr>${name}<td colspan="7" class="muted">Chưa có dữ liệu. Bấm Quét ngay để cập nhật.</td></tr>`;
      }

      const t = loc.thresholds;
      const days = ["Hôm nay", "Ngày mai", "Ngày kia"]
        .map((label, i) => {
          const d = w.daily_forecast?.[i];
          if (!d) return `<td data-label="${label}">–</td>`;
          const rainMeta = `${d.precipitation_sum_mm.toFixed(1)} mm${d.precipitation_probability_max != null ? ` · ${Math.round(d.precipitation_probability_max)}%` : ""}`;
          const uvMeta = d.uv_index_max != null ? `<small>UV ${d.uv_index_max.toFixed(1)}</small>` : "";
          return `<td data-label="${label}"><div class="day">${weatherIcon(d.weather_code, d.weather_label)}<div>${Math.round(d.temp_min_c)}–${Math.round(d.temp_max_c)}°<small>${rainMeta}</small>${uvMeta}</div></div></td>`;
        })
        .join("");
      const tempOver = w.temperature_c >= t.temp_high_c || w.temperature_c <= t.temp_low_c;

      return `
        <tr>
          ${name}
          <td><div class="now">${weatherIcon(w.weather_code, w.weather_label)}<div><b>${flag(`${w.temperature_c.toFixed(1)}°`, tempOver)}</b><small>${escapeHtml(getWeatherLabel(w.weather_code, w.weather_label))}, <span class="nowrap">cảm giác ${w.apparent_temperature_c.toFixed(0)}°</span></small></div></div></td>
          <td class="num" data-label="Độ ẩm">${w.humidity_pct}%</td>
          <td class="num" data-label="Gió giật">${flag(`${w.wind_gusts_kmh.toFixed(0)} km/h`, w.wind_gusts_kmh >= t.wind_threshold_kmh)}</td>
          <td class="num" data-label="US AQI">${w.us_aqi != null ? flag(Math.round(w.us_aqi), w.us_aqi >= t.aqi_threshold) : "–"}</td>
          ${days}
        </tr>`;
    })
    .join("");
}

// GDACS gives a multi-country drought one arbitrary point, so it can't be shown on the map.
function isRegionalDrought(a) {
  return a.id.startsWith("gdacs:DR:") && a.region_or_location.split(",").filter((c) => c.trim()).length > 1;
}

// Titles are stored in English (NCHMF's are Vietnamese, with a trailing timestamp).
function displayTitle(a) {
  if (a.source === "NCHMF") return a.title.replace(/\s*\(\d{1,2}\/[^)]*\)?\s*$/, "");
  if (a.source === "USGS") return a.title.replace(/^M([\d.]+) Earthquake — /, "Động đất M$1, ");
  if (a.source === "OPEN_METEO") {
    const value = a.title.match(/\(([^)]*\d[^)]*)\)$/)?.[1];
    return `${CATEGORY_LABELS[a.category] ?? "Bản tin"} tại ${a.region_or_location}${value ? ` (${value})` : ""}`;
  }
  if (isRegionalDrought(a)) {
    const countries = a.region_or_location.split(",").map((c) => c.trim()).filter(Boolean);
    return countries.includes("Vietnam")
      ? `Hạn hán: Việt Nam và ${countries.length - 1} nước khác`
      : `Hạn hán: ${countries[0]} và ${countries.length - 1} nước khác`;
  }
  return a.title
    .replace(/^\[GDACS \w+\] /, "")
    .replace(/^Drought in /, "Hạn hán: ")
    .replace(/^Flood in /, "Lũ lụt: ")
    .replace(/(, )+/g, ", ");
}

function isLocalAlert(a) {
  return (
    a.source === "NCHMF" || a.source === "OPEN_METEO" || /viet\s?nam/i.test(a.region_or_location)
  );
}

function renderAlert(a) {
  // NCHMF's raw summary only repeats the title
  const summary = a.ai_summary || (a.source === "NCHMF" ? "" : a.raw_summary);
  return `
    <article class="alert sev-${escapeHtml(a.severity)}">
      <div class="alert-meta"><strong>${SEVERITY_LABELS[a.severity] ?? escapeHtml(a.severity)}</strong> · ${formatTimestamp(a.detected_at)} · ${a.source === "OPEN_METEO" ? "Open-Meteo" : escapeHtml(a.source)}</div>
      <h4>${escapeHtml(displayTitle(a))}</h4>
      ${summary ? `<p>${escapeHtml(summary)}</p>` : ""}
      ${a.advice ? `<p>${escapeHtml(a.advice)}</p>` : ""}
      <div class="alert-meta">
        ${a.source_url ? `<a href="${escapeHtml(a.source_url)}" target="_blank" rel="noreferrer">Bản tin gốc</a>` : ""}
        ${a.ai_summary ? "" : `<button class="ghost" data-summarize-id="${escapeHtml(a.id)}" type="button">Tóm tắt bằng AI</button>`}
        ${a.notified_telegram ? "Đã gửi Telegram" : ""}
      </div>
    </article>`;
}

// The rest go behind a <details> so the page stays short on phones.
const ALERTS_SHOWN = 5;

function renderAlerts() {
  const sourceFilter = document.getElementById("filter-source").value;
  const sevFilter = document.getElementById("filter-severity").value;

  const filtered = state.alerts.filter((a) => {
    if (sourceFilter !== "ALL" && a.source !== sourceFilter) return false;
    if (sevFilter !== "ALL" && a.severity !== sevFilter) return false;
    return true;
  });

  const fill = (id, alerts) => {
    const el = document.getElementById(id);
    const open = el.querySelector(".more")?.open ? " open" : "";
    const rest = alerts.slice(ALERTS_SHOWN);
    el.innerHTML =
      alerts.slice(0, ALERTS_SHOWN).map(renderAlert).join("") ||
      '<p class="muted empty">Không có bản tin phù hợp.</p>';
    if (rest.length) {
      el.innerHTML += `<details class="more"${open}><summary>${rest.length} bản tin khác</summary>${rest.map(renderAlert).join("")}</details>`;
    }
  };
  fill("alerts-local", filtered.filter(isLocalAlert));
  fill("alerts-world", filtered.filter((a) => !isLocalAlert(a)));

  document.querySelectorAll("[data-summarize-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-summarize-id");
      btn.disabled = true;
      btn.textContent = "Đang tóm tắt...";
      try {
        const res = await fetch(`/api/alerts/${encodeURIComponent(id)}/summarize`, { method: "POST" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Không tạo được tóm tắt");
        showToast("Đã tạo tóm tắt.", "ok");
        await loadOverview();
      } catch (err) {
        showToast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "Tóm tắt bằng AI";
      }
    });
  });
}

const TEMP_CHART = {
  key: "temp",
  title: "Nhiệt độ",
  color: "#b84a00",
  value: (v) => `${v.toFixed(1)}°`,
  stats: (ys) => `thấp nhất ${Math.min(...ys).toFixed(1)}°, cao nhất ${Math.max(...ys).toFixed(1)}°`,
};

const HISTORY_CHARTS = [
  TEMP_CHART,
  {
    key: "rain",
    title: "Lượng mưa mỗi ngày",
    color: "#14536b",
    bars: 86400,
    value: (v) => `${v.toFixed(1)} mm`,
    stats: (ys) => `tổng ${ys.reduce((a, b) => a + b, 0).toFixed(1)} mm`,
  },
  {
    key: "aqi",
    title: "US AQI",
    color: "#5b6570",
    value: (v) => `${Math.round(v)}`,
    stats: (ys) => `trung bình ${Math.round(ys.reduce((a, b) => a + b, 0) / ys.length)}, cao nhất ${Math.round(Math.max(...ys))}`,
  },
];

const FORECAST_CHARTS = [
  TEMP_CHART,
  {
    key: "rain",
    title: "Lượng mưa mỗi giờ",
    color: "#14536b",
    bars: 3600,
    value: (v) => `${v.toFixed(1)} mm`,
    stats: (ys, data) => {
      const probs = data.prob.filter((v) => v != null);
      const chance = probs.length ? `, khả năng mưa cao nhất ${Math.round(Math.max(...probs))}%` : "";
      return `tổng ${ys.reduce((a, b) => a + b, 0).toFixed(1)} mm${chance}`;
    },
  },
  {
    key: "gust",
    title: "Gió giật",
    color: "#5b6570",
    value: (v) => `${Math.round(v)} km/h`,
    stats: (ys) => `mạnh nhất ${Math.round(Math.max(...ys))} km/h`,
  },
  {
    key: "uv",
    title: "Chỉ số UV",
    color: "#8a6500",
    zero: true,
    value: (v) => v.toFixed(1),
    stats: (ys) => `cao nhất ${Math.max(...ys).toFixed(1)}`,
  },
];

const hist = { loc: null, range: "48h", cache: {}, plots: [] };

const chartUrl = (kind, loc) => `/api/charts/${kind}?lat=${loc.lat}&lon=${loc.lon}`;

// The forecast view needs its own request; both history ranges share one fetch.
async function fetchForecast(loc) {
  const res = await fetch(chartUrl("forecast", loc));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const weather = await res.json();
  const h = weather.hourly;
  const pick = (field) => [h.time, h[field]];
  return {
    tz: weather.timezone,
    temp: pick("temperature_2m"),
    rain: pick("precipitation"),
    prob: h.precipitation_probability,
    gust: pick("wind_gusts_10m"),
    uv: pick("uv_index"),
  };
}

// History comes from Open-Meteo through the Worker; the app stores only the latest snapshot.
async function fetchHistory(loc) {
  const [weatherRes, aqiRes] = await Promise.all([
    fetch(chartUrl("history", loc)),
    fetch(chartUrl("aqi", loc)).catch(() => null),
  ]);
  if (!weatherRes.ok) throw new Error(`HTTP ${weatherRes.status}`);
  const weather = await weatherRes.json();
  const aqi = aqiRes?.ok ? await aqiRes.json() : null;

  const now = Date.now() / 1000;
  const past = (h, field) => {
    const end = h.time.findLastIndex((t) => t <= now) + 1;
    return [h.time.slice(0, end), h[field].slice(0, end)];
  };
  return {
    tz: weather.timezone,
    temp: past(weather.hourly, "temperature_2m"),
    // Today's total is partly forecast, so it is left out.
    rain: [weather.daily.time.slice(0, -1), weather.daily.precipitation_sum.slice(0, -1)],
    aqi: aqi ? past(aqi.hourly, "us_aqi") : null,
  };
}

function viewKey() {
  return hist.range === "48h" ? "forecast" : "history";
}

// Loads the active view's data once per location; a stale resolve is dropped
// because openHistory replaces hist.cache.
function ensureViewData() {
  const key = viewKey();
  const entry = (hist.cache[key] ??= { data: null, failed: false });
  if (entry.data || entry.failed || entry.promise || !hist.loc) return;
  const loc = hist.loc;
  const fetcher = key === "forecast" ? fetchForecast : fetchHistory;
  entry.promise = fetcher(loc)
    .then((data) => {
      entry.data = data;
    })
    .catch(() => {
      entry.failed = true;
    })
    .finally(() => {
      entry.promise = null;
      if (hist.loc === loc) renderHistory();
    });
}

function renderHistory() {
  hist.plots.forEach((u) => u.destroy());
  hist.plots = [];
  document.querySelectorAll("#history-range button").forEach((btn) => {
    const active = btn.dataset.range === hist.range;
    btn.classList.toggle("outline", !active);
    btn.setAttribute("aria-pressed", active);
  });

  const box = document.getElementById("history-charts");
  const status = document.getElementById("history-status");
  box.innerHTML = "";
  ensureViewData();
  const view = hist.cache[viewKey()];
  status.textContent = view?.failed
    ? "Không tải được dữ liệu từ Open-Meteo. Hãy thử lại sau."
    : view?.data
      ? ""
      : "Đang tải…";
  if (!view?.data) return;
  if (typeof uPlot === "undefined") {
    status.textContent = "Đang tải thư viện biểu đồ…";
    return;
  }

  const forecast = hist.range === "48h";
  const days = hist.range === "7d" ? 7 : 30;
  const { tz } = view.data;
  const fmt = (options) => {
    const f = new Intl.DateTimeFormat("vi-VN", { timeZone: tz, ...options });
    return (ts) => f.format(ts * 1000);
  };
  const dayLabel = fmt({ day: "2-digit", month: "2-digit" });
  const hourLabel = fmt({ hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
  const hourOnly = fmt({ hour: "2-digit", minute: "2-digit" });
  const font = '12px "Be Vietnam Pro", system-ui, sans-serif';
  const axis = { font, stroke: "#5b6570", grid: { stroke: "#dde2e6", width: 1 }, ticks: { show: false } };
  const xAxis = forecast
    ? {
        ...axis,
        space: 60,
        incrs: [1, 2, 3, 6, 12].map((h) => h * 3600),
        // Midnight ticks get the date so the day change is visible.
        values: (u, splits) =>
          splits.map((ts) => (uPlot.tzDate(new Date(ts * 1000), tz).getHours() === 0 ? dayLabel(ts) : hourOnly(ts))),
      }
    : {
        ...axis,
        space: 56,
        incrs: [1, 2, 3, 5, 7, 14].map((d) => d * 86400),
        values: (u, splits) => splits.map(dayLabel),
      };

  for (const chart of forecast ? FORECAST_CHARTS : HISTORY_CHARTS) {
    const series = view.data[chart.key];
    const count = forecast ? 48 : chart.bars ? days : days * 24;
    const xs = series?.[0].slice(-count) ?? [];
    const ys = series?.[1].slice(-count) ?? [];
    const known = ys.filter((v) => v != null);

    const block = document.createElement("div");
    block.className = "chart-block";
    block.innerHTML = `<h4>${chart.title} <small class="muted">${known.length ? chart.stats(known, view.data) : "không có dữ liệu"}</small></h4>`;
    box.append(block);
    if (!known.length) continue;

    const plot = new uPlot(
      {
        width: block.clientWidth,
        height: 180,
        tzDate: (ts) => uPlot.tzDate(new Date(ts * 1000), tz),
        cursor: { drag: { x: false, y: false } },
        scales:
          chart.bars || chart.zero
            ? {
                x: chart.bars ? { range: (u, min, max) => [min, max + chart.bars] } : {},
                y: { range: (u, min, max) => [0, Math.max(max, 1) * 1.1] },
              }
            : {},
        series: [
          { label: "Thời điểm", value: (u, ts) => (ts == null ? "–" : (chart.bars === 86400 ? dayLabel : hourLabel)(ts)) },
          {
            label: chart.title,
            stroke: chart.color,
            width: 1.5,
            points: { show: false },
            value: (u, v) => (v == null ? "–" : chart.value(v)),
            ...(chart.bars ? { fill: chart.color, paths: uPlot.paths.bars({ size: [0.7], align: 1 }) } : {}),
          },
        ],
        axes: [xAxis, { ...axis, size: 44 }],
      },
      [xs, ys],
      block,
    );
    // uPlot only follows the mouse. Locking keeps the emulated mouse events after a touch from clearing the values.
    const follow = (e) => {
      plot.cursor._lock = true;
      const rect = plot.over.getBoundingClientRect();
      plot.setCursor({ left: e.touches[0].clientX - rect.left, top: e.touches[0].clientY - rect.top });
    };
    plot.over.addEventListener("touchstart", follow, { passive: true });
    plot.over.addEventListener("touchmove", follow, { passive: true });
    plot.over.addEventListener("pointermove", (e) => {
      if (e.pointerType === "mouse") plot.cursor._lock = false;
    });
    hist.plots.push(plot);
  }
}

async function openHistory(locId) {
  const loc = state.locations.find((l) => l.id === locId);
  if (!loc) return;
  Object.assign(hist, { loc, cache: {} });
  document.getElementById("modal-history-title").textContent = loc.name;
  document.getElementById("modal-history").showModal();
  document.getElementById("history-status").textContent = "Đang tải biểu đồ…";
  ensureViewData();
  try {
    await loadScriptOnce("https://cdn.jsdelivr.net/npm/uplot@1.6.32/dist/uPlot.iife.min.js");
    renderHistory();
  } catch (err) {
    document.getElementById("history-status").textContent = err.message;
  }
}

const TRIGGER_LABELS = { cron: "Tự động", manual: "Thủ công", telegram: "Telegram" };
const RUN_STATUS_LABELS = { completed: "Xong", failed: "Lỗi", running: "Đang chạy" };

function renderRuns() {
  const tbody = document.getElementById("runs-tbody");
  if (!state.runs.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted">Chưa có lượt quét nào.</td></tr>';
    return;
  }
  tbody.innerHTML = state.runs
    .map(
      (r) => `
      <tr>
        <td>${formatTimestamp(r.started_at)}</td>
        <td>${escapeHtml(TRIGGER_LABELS[r.trigger_type] ?? r.trigger_type)}</td>
        <td${r.status === "failed" ? ` class="over" title="${escapeHtml(r.error_message)}"` : ""}>${escapeHtml(RUN_STATUS_LABELS[r.status] ?? r.status)}</td>
        <td class="num">${r.new_alerts_count}</td>
        <td class="num">${r.telegram_sent_count}</td>
      </tr>`,
    )
    .join("");
}

function renderCitiesManager() {
  const list = document.getElementById("cities-manager-list");
  list.innerHTML = state.locations
    .map(
      (loc) => `
      <div class="loc-row ${loc.enabled ? "enabled" : ""}" data-loc-id="${escapeHtml(loc.id)}">
        <div class="loc-head">
          <div><strong>${escapeHtml(loc.name)}</strong> <span class="muted">${escapeHtml(loc.region)}</span></div>
          <label><input type="checkbox" class="loc-toggle" ${loc.enabled ? "checked" : ""} /> Theo dõi</label>
        </div>
        <div class="loc-fields">
          <label>Mưa (mm/h)<input type="number" step="1" class="th-rain" value="${loc.thresholds.rain_threshold_mm}" /></label>
          <label>Gió giật (km/h)<input type="number" step="1" class="th-wind" value="${loc.thresholds.wind_threshold_kmh}" /></label>
          <label>Nóng (°C)<input type="number" step="0.5" class="th-high" value="${loc.thresholds.temp_high_c}" /></label>
          <label>Rét (°C)<input type="number" step="0.5" class="th-low" value="${loc.thresholds.temp_low_c}" /></label>
          <label>US AQI<input type="number" step="5" class="th-aqi" value="${loc.thresholds.aqi_threshold}" /></label>
          <button type="button" class="outline btn-save-loc">Lưu</button>
        </div>
      </div>`,
    )
    .join("");

  list.querySelectorAll(".loc-row").forEach((row) => {
    const locId = row.getAttribute("data-loc-id");
    const toggle = row.querySelector(".loc-toggle");
    const saveBtn = row.querySelector(".btn-save-loc");

    const persist = async () => {
      saveBtn.disabled = true;
      try {
        const res = await fetch(`/api/locations/${encodeURIComponent(locId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            enabled: toggle.checked,
            rain_threshold_mm: Number(row.querySelector(".th-rain").value),
            wind_threshold_kmh: Number(row.querySelector(".th-wind").value),
            temp_high_c: Number(row.querySelector(".th-high").value),
            temp_low_c: Number(row.querySelector(".th-low").value),
            aqi_threshold: Number(row.querySelector(".th-aqi").value),
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Không thể lưu địa điểm");
        row.classList.toggle("enabled", toggle.checked);
        showToast(`Đã cập nhật ${data.location.name}.`, "ok");
        await loadOverview();
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        saveBtn.disabled = false;
      }
    };

    toggle.addEventListener("change", persist);
    saveBtn.addEventListener("click", persist);
  });
}

function populateSettingsModal() {
  if (!state.settings) return;
  document.getElementById("set-ai-enabled").checked = state.settings.ai_summary_enabled;
  document.getElementById("set-tg-enabled").checked = state.settings.telegram_enabled;
  document.getElementById("set-min-severity").value = state.settings.min_telegram_severity;
  document.getElementById("set-tg-chat-id").value = state.settings.telegram_chat_id || "";

  const hasToken = Boolean(state.telegramStatus?.hasBotToken);
  document.getElementById("tg-token-badge").textContent = hasToken ? "đã cấu hình" : "chưa cấu hình";
  document.getElementById("tg-token-hint").hidden = hasToken;
}

async function loadOverview() {
  const res = await fetch("/api/overview");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  state.locations = data.locations || [];
  state.alerts = data.alerts || [];
  state.runs = data.runs || [];
  state.settings = data.settings || null;
  state.telegramStatus = data.telegramStatus || null;

  document.getElementById("last-updated-text").textContent = `Cập nhật ${formatTimestamp(data.serverTime)}`;
  renderSummary();
  renderCities();
  renderAlerts();
  renderRuns();
  renderMap();
  try {
    renderExpertInsights();
  } catch (err) {
    console.error("expert_insights_render_failed", err);
  }
}

async function triggerScan() {
  if (state.scanning) return;
  state.scanning = true;
  const btn = document.getElementById("btn-scan-now");
  btn.disabled = true;
  btn.textContent = "Đang quét…";

  try {
    const res = await fetch("/api/scan", { method: "POST" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Không thể bắt đầu quét");

    const instanceId = data.instanceId;
    showToast("Đang quét các nguồn dữ liệu…", "info");

    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const statusRes = await fetch(`/api/scan/${encodeURIComponent(instanceId)}`);
      if (!statusRes.ok) break;
      const statusData = await statusRes.json();
      const wfStatus = statusData.status?.status;
      if (wfStatus === "complete") {
        const out = statusData.status?.output || {};
        showToast(
          `Quét xong, có ${out.newAlertsCount ?? 0} bản tin mới.`,
          "ok",
        );
        await loadOverview();
        return;
      }
      if (wfStatus === "errored" || wfStatus === "terminated") {
        throw new Error(statusData.status?.error?.message || "Lượt quét gặp lỗi.");
      }
    }
    await loadOverview();
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    state.scanning = false;
    btn.disabled = false;
    btn.textContent = "Quét ngay";
  }
}

function openModal(id) {
  if (id === "modal-cities") renderCitiesManager();
  if (id === "modal-settings") populateSettingsModal();
  document.getElementById(id).showModal();
}

function closeModal(id) {
  document.getElementById(id).close();
}

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("btn-scan-now").addEventListener("click", triggerScan);
  document.getElementById("btn-open-cities").addEventListener("click", () => openModal("modal-cities"));
  document.getElementById("btn-open-settings").addEventListener("click", () => openModal("modal-settings"));
  document.getElementById("cities-tbody").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-history-id]");
    if (btn) openHistory(btn.dataset.historyId);
  });
  document.getElementById("history-range").addEventListener("click", (e) => {
    const range = e.target.dataset.range;
    if (!range || range === hist.range) return;
    hist.range = range;
    renderHistory();
  });
  new ResizeObserver(() => {
    hist.plots.forEach((u) => u.setSize({ width: u.root.parentElement.clientWidth, height: 180 }));
  }).observe(document.getElementById("history-charts"));
  document.getElementById("filter-source").addEventListener("change", renderAlerts);
  document.getElementById("filter-severity").addEventListener("change", renderAlerts);

  const runCitySearch = async () => {
    const input = document.getElementById("city-search-input");
    const box = document.getElementById("city-search-results");
    const q = (input.value || "").trim();
    if (q.length < 2) {
      box.innerHTML = "";
      return;
    }
    box.innerHTML = '<div class="muted">Đang tìm thành phố...</div>';
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      const results = data.results || [];
      if (results.length === 0) {
        box.innerHTML = '<div class="muted">Không tìm thấy địa điểm phù hợp.</div>';
        return;
      }
      box.innerHTML = results
        .map(
          (r, idx) => `
          <div class="search-item">
            <div><strong>${escapeHtml(r.name)}</strong> <span class="muted">${escapeHtml(r.region)} (${r.lat.toFixed(2)}, ${r.lon.toFixed(2)})</span></div>
            <button type="button" class="outline" data-add-geo="${idx}">Thêm</button>
          </div>`,
        )
        .join("");
      box.querySelectorAll("[data-add-geo]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const item = results[Number(btn.getAttribute("data-add-geo"))];
          btn.disabled = true;
          btn.textContent = "Đang thêm...";
          try {
            const addRes = await fetch("/api/locations", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(item),
            });
            if (!addRes.ok) throw new Error("Không thể thêm địa điểm");
            showToast(`Đã thêm ${item.name}.`, "ok");
            input.value = "";
            box.innerHTML = "";
            await loadOverview();
            renderCitiesManager();
          } catch (err) {
            showToast(err.message, "error");
            btn.disabled = false;
            btn.textContent = "Thêm";
          }
        });
      });
    } catch {
      box.innerHTML = '<div class="muted">Lỗi tìm kiếm địa điểm.</div>';
    }
  };

  document.getElementById("btn-city-search").addEventListener("click", runCitySearch);
  document.getElementById("city-search-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runCitySearch();
    }
  });

  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.getAttribute("data-close-modal")));
  });

  document.querySelectorAll("dialog").forEach((dialog) => {
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog) dialog.close();
    });
  });

  document.getElementById("settings-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ai_summary_enabled: document.getElementById("set-ai-enabled").checked,
          telegram_enabled: document.getElementById("set-tg-enabled").checked,
          min_telegram_severity: document.getElementById("set-min-severity").value,
          telegram_chat_id: document.getElementById("set-tg-chat-id").value,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Lưu thất bại");
      closeModal("modal-settings");
      showToast("Đã lưu cài đặt.", "ok");
      await loadOverview();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  document.getElementById("btn-test-tg").addEventListener("click", async () => {
    const btn = document.getElementById("btn-test-tg");
    btn.disabled = true;
    try {
      await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          telegram_chat_id: document.getElementById("set-tg-chat-id").value,
        }),
      });
      const res = await fetch("/api/telegram/test", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Gửi test thất bại");
      showToast(data.message, "ok");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  renderMap();
  loadOverview().catch((err) => {
    showToast(`Lỗi tải dữ liệu: ${err.message}`, "error");
  });
});
