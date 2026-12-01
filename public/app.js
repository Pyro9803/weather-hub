const state = {
  locations: [],
  alerts: [],
  runs: [],
  settings: null,
  telegramStatus: null,
  map: null,
  markersLayer: null,
  scanning: false,
};

// Display labels for Vietnamese web UI
const CATEGORY_LABELS = {
  STORM: "🌀 Bão / ATNĐ",
  FLOOD: "🌊 Lũ / Ngập",
  LANDSLIDE: "⛰️ Lũ quét / Sạt lở",
  EARTHQUAKE: "🫨 Động đất",
  HEAVY_RAIN: "⛈️ Mưa lớn / Dông",
  EXTREME_HEAT: "🔥 Nắng nóng",
  COLD_SURGE: "❄️ Rét đậm",
  STRONG_WIND: "💨 Gió mạnh",
  AIR_QUALITY: "😷 AQI kém",
  OTHER: "⚠️ Bản tin",
};

const SEVERITY_LABELS = {
  CRITICAL: "KHẨN CẤP",
  HIGH: "NGUY HIỂM",
  MODERATE: "CẢNH BÁO",
  INFO: "THÔNG TIN",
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
  el.className = `toast ${type === "error" ? "toast-error" : type === "ok" ? "toast-ok" : ""}`;
  el.hidden = false;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    el.hidden = true;
  }, 5000);
}

function initMap() {
  if (state.map || typeof L === "undefined") return;
  state.map = L.map("vn-map", {
    center: [16.5, 106.5],
    zoom: 4,
    scrollWheelZoom: false,
  });
  L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
    attribution: "&copy; OpenStreetMap &copy; CARTO",
    maxZoom: 18,
  }).addTo(state.map);
  state.markersLayer = L.layerGroup().addTo(state.map);
}

function renderMap() {
  initMap();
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
    const color =
      sev === "CRITICAL" || sev === "HIGH"
        ? "#ef4444"
        : sev === "MODERATE"
          ? "#eab308"
          : "#22c55e";

    const w = loc.weather;
    const popupHtml = w
      ? `<b>${escapeHtml(loc.name)}</b><br/>🌡️ ${w.temperature_c.toFixed(1)}°C · ${escapeHtml(getWeatherLabel(w.weather_code, w.weather_label))}<br/>💧 Ẩm ${w.humidity_pct}% · 💨 Giật ${w.wind_gusts_kmh.toFixed(0)} km/h<br/>😷 US AQI: ${w.us_aqi ?? "N/A"}`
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
    if (alert.lat == null || alert.lon == null || alert.source === "OPEN_METEO") continue;
    const color =
      alert.severity === "CRITICAL"
        ? "#ef4444"
        : alert.severity === "HIGH"
          ? "#f97316"
          : "#eab308";

    L.circleMarker([alert.lat, alert.lon], {
      radius: 10,
      fillColor: color,
      color,
      weight: 2,
      fillOpacity: 0.35,
    })
      .bindPopup(`<b>[${escapeHtml(alert.source)}] ${escapeHtml(alert.title)}</b><br/>${escapeHtml(alert.ai_summary || alert.raw_summary || "")}`)
      .addTo(state.markersLayer);
  }
}

function renderKpis() {
  const highCount = state.alerts.filter(
    (a) => a.severity === "CRITICAL" || a.severity === "HIGH",
  ).length;
  const aiCount = state.alerts.filter((a) => Boolean(a.ai_summary)).length;

  document.getElementById("kpi-high").textContent = String(highCount);
  document.getElementById("kpi-total").textContent = String(state.alerts.length);
  document.getElementById("kpi-ai-count").textContent = String(aiCount);
  document.getElementById("kpi-ai-status").textContent = state.settings?.ai_summary_enabled
    ? "Workers AI đang bật"
    : "Workers AI đang tắt";

  const tgReady = Boolean(state.telegramStatus?.hasBotToken && state.telegramStatus?.hasChatId);
  document.getElementById("kpi-tg-status").textContent = tgReady ? "Sẵn sàng" : "Chưa nối";
  document.getElementById("kpi-tg-sub").textContent = tgReady
    ? `Ngưỡng gửi: >= ${state.settings?.min_telegram_severity ?? "MODERATE"}`
    : !state.telegramStatus?.hasBotToken
      ? "Cần cấu hình TELEGRAM_BOT_TOKEN"
      : "Cần nhập Chat ID trong Cài đặt";

  const enabledCount = state.locations.filter((l) => l.enabled).length;
  document.getElementById("enabled-city-count").textContent = String(enabledCount);
}

function renderCities() {
  const container = document.getElementById("cities-grid");
  const enabled = state.locations.filter((l) => l.enabled);

  if (enabled.length === 0) {
    container.innerHTML =
      '<div class="empty-state">Chưa chọn địa điểm nào. Bấm <strong>Địa điểm</strong> ở góc trên để thêm thành phố.</div>';
    return;
  }

  container.innerHTML = enabled
    .map((loc) => {
      const w = loc.weather;
      if (!w) {
        return `
          <article class="city-card">
            <div class="city-top">
              <div>
                <div class="city-name">${escapeHtml(loc.name)}</div>
                <div class="city-region">${escapeHtml(loc.region)}</div>
              </div>
              <span class="city-temp">--°</span>
            </div>
            <div class="city-condition">Chưa có dữ liệu — bấm "Quét ngay"</div>
          </article>
        `;
      }

      const forecastHtml = (w.daily_forecast || [])
        .slice(0, 3)
        .map(
          (d) => `
          <div class="forecast-day">
            <span>${escapeHtml(d.date.slice(5))}</span>
            <strong>${Math.round(d.temp_min_c)}°–${Math.round(d.temp_max_c)}°</strong>
            <span>🌧️ ${d.precipitation_sum_mm.toFixed(1)}mm</span>
          </div>`,
        )
        .join("");

      const riverText =
        w.river_discharge_m3s != null ? `${w.river_discharge_m3s.toFixed(0)} m³/s` : "N/A";
      const condLabel = getWeatherLabel(w.weather_code, w.weather_label);

      return `
        <article class="city-card">
          <div class="city-top">
            <div>
              <div class="city-name">${escapeHtml(loc.name)}</div>
              <div class="city-region">${escapeHtml(loc.region)} · ${formatTimestamp(w.updated_at)}</div>
            </div>
            <span class="city-temp">${w.temperature_c.toFixed(1)}°C</span>
          </div>
          <div class="city-condition">${escapeHtml(condLabel)} (cảm giác ${w.apparent_temperature_c.toFixed(1)}°C)</div>
          <div class="city-metrics">
            <div class="metric-pill">💧 Ẩm: <strong>${w.humidity_pct}%</strong></div>
            <div class="metric-pill">💨 Gió giật: <strong>${w.wind_gusts_kmh.toFixed(0)} km/h</strong></div>
            <div class="metric-pill">😷 US AQI: <strong>${w.us_aqi != null ? Math.round(w.us_aqi) : "N/A"}</strong></div>
            <div class="metric-pill">🌊 Sông: <strong>${riverText}</strong></div>
          </div>
          <div class="forecast-strip">${forecastHtml}</div>
        </article>
      `;
    })
    .join("");
}

function renderAlerts() {
  const sourceFilter = document.getElementById("filter-source").value;
  const sevFilter = document.getElementById("filter-severity").value;
  const list = document.getElementById("alerts-list");

  const filtered = state.alerts.filter((a) => {
    if (sourceFilter !== "ALL" && a.source !== sourceFilter) return false;
    if (sevFilter !== "ALL" && a.severity !== sevFilter) return false;
    return true;
  });

  if (filtered.length === 0) {
    list.innerHTML =
      '<div class="empty-state">Không có bản tin phù hợp bộ lọc. Bấm <strong>🔄 Quét ngay</strong> để cập nhật dữ liệu mới nhất.</div>';
    return;
  }

  list.innerHTML = filtered
    .map((a) => {
      const catText = CATEGORY_LABELS[a.category] ?? "⚠️ Bản tin";
      const sevText = SEVERITY_LABELS[a.severity] ?? a.severity;
      const aiSection = a.ai_summary
        ? `<div class="ai-box">
             <span class="ai-box-label">✨ Tóm tắt Workers AI</span>
             <div>${escapeHtml(a.ai_summary)}</div>
             ${a.advice ? `<div class="ai-advice">🛡️ <strong>Khuyến nghị:</strong> ${escapeHtml(a.advice)}</div>` : ""}
           </div>`
        : `<p class="alert-summary">${escapeHtml(a.raw_summary || "")}</p>`;

      const summarizeBtn = !a.ai_summary
        ? `<button class="btn btn-ghost btn-sm" data-summarize-id="${escapeHtml(a.id)}" type="button">✨ Tóm tắt AI</button>`
        : "";

      return `
        <article class="alert-card sev-${escapeHtml(a.severity)}">
          <div class="alert-meta">
            <div class="badges">
              <span class="badge badge-${escapeHtml(a.severity)}">${sevText}</span>
              <span class="badge badge-source">${escapeHtml(a.source)}</span>
              <span class="badge badge-source">${catText}</span>
              ${a.notified_telegram ? '<span class="badge badge-tg">✓ Đã gửi TG</span>' : ""}
            </div>
            <span class="muted">${formatTimestamp(a.detected_at)}</span>
          </div>
          <h3 class="alert-title">${escapeHtml(a.title)}</h3>
          ${aiSection}
          <div class="alert-footer">
            <span>📍 ${escapeHtml(a.region_or_location)}</span>
            <div class="badges">
              ${summarizeBtn}
              ${a.source_url ? `<a href="${escapeHtml(a.source_url)}" target="_blank" rel="noreferrer">Nguồn gốc ↗</a>` : ""}
            </div>
          </div>
        </article>
      `;
    })
    .join("");

  list.querySelectorAll("[data-summarize-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-summarize-id");
      btn.disabled = true;
      btn.textContent = "Đang tóm tắt...";
      try {
        const res = await fetch(`/api/alerts/${encodeURIComponent(id)}/summarize`, { method: "POST" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Lỗi Workers AI");
        showToast("Đã tạo tóm tắt tiếng Việt bằng Workers AI!", "ok");
        await loadOverview();
      } catch (err) {
        showToast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "✨ Tóm tắt AI";
      }
    });
  });
}

function renderRuns() {
  const tbody = document.getElementById("runs-tbody");
  if (!state.runs.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted">Chưa có lượt quét nào. Hãy bấm "Quét ngay".</td></tr>';
    return;
  }
  tbody.innerHTML = state.runs
    .map(
      (r) => `
      <tr>
        <td>${formatTimestamp(r.started_at)}</td>
        <td><code>${escapeHtml(r.trigger_type)}</code></td>
        <td><span class="badge ${r.status === "completed" ? "badge-tg" : r.status === "failed" ? "badge-CRITICAL" : "badge-INFO"}">${escapeHtml(r.status)}</span></td>
        <td><strong>${r.new_alerts_count}</strong></td>
        <td>${r.telegram_sent_count}</td>
      </tr>`,
    )
    .join("");
}

function renderCitiesManager() {
  const list = document.getElementById("cities-manager-list");
  list.innerHTML = state.locations
    .map(
      (loc) => `
      <div class="city-mgr-row ${loc.enabled ? "enabled" : ""}" data-loc-id="${escapeHtml(loc.id)}">
        <div class="city-mgr-head">
          <div>
            <strong>${escapeHtml(loc.name)}</strong>
            <span class="city-region"> · ${escapeHtml(loc.region)} (${loc.lat.toFixed(2)}, ${loc.lon.toFixed(2)})</span>
          </div>
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:0.8rem;">
            <input type="checkbox" class="loc-toggle" ${loc.enabled ? "checked" : ""} />
            Theo dõi
          </label>
        </div>
        <div class="threshold-inputs">
          <label>Mưa (mm/h)<input type="number" step="1" class="th-rain" value="${loc.thresholds.rain_threshold_mm}" /></label>
          <label>Gió giật (km/h)<input type="number" step="1" class="th-wind" value="${loc.thresholds.wind_threshold_kmh}" /></label>
          <label>Nóng (°C)<input type="number" step="0.5" class="th-high" value="${loc.thresholds.temp_high_c}" /></label>
          <label>Rét (°C)<input type="number" step="0.5" class="th-low" value="${loc.thresholds.temp_low_c}" /></label>
          <label>US AQI<input type="number" step="5" class="th-aqi" value="${loc.thresholds.aqi_threshold}" /></label>
          <button type="button" class="btn btn-secondary btn-sm btn-save-loc">Lưu</button>
        </div>
      </div>`,
    )
    .join("");

  list.querySelectorAll(".city-mgr-row").forEach((row) => {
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

  const badge = document.getElementById("tg-token-badge");
  if (state.telegramStatus?.hasBotToken) {
    badge.textContent = "✅ Đã cấu hình TELEGRAM_BOT_TOKEN trên Worker";
    badge.style.color = "#86efac";
  } else {
    badge.textContent = "⚠️ Chưa thiết lập TELEGRAM_BOT_TOKEN";
    badge.style.color = "#fde047";
  }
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
  renderKpis();
  renderCities();
  renderAlerts();
  renderRuns();
  renderMap();
}

async function triggerScan() {
  if (state.scanning) return;
  state.scanning = true;
  const btn = document.getElementById("btn-scan-now");
  const spinner = document.getElementById("scan-spinner");
  btn.disabled = true;
  spinner.hidden = false;

  try {
    const res = await fetch("/api/scan", { method: "POST" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Không thể khởi chạy Workflow");

    const instanceId = data.instanceId;
    showToast("Workflow đang quét Open-Meteo, GDACS, USGS & NCHMF...", "info");

    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const statusRes = await fetch(`/api/scan/${encodeURIComponent(instanceId)}`);
      if (!statusRes.ok) break;
      const statusData = await statusRes.json();
      const wfStatus = statusData.status?.status;
      if (wfStatus === "complete") {
        const out = statusData.status?.output || {};
        showToast(
          `Quét xong! Kiểm tra ${out.sourcesChecked ?? "?"} nguồn, ghi nhận ${out.newAlertsCount ?? 0} bản tin mới (đã gửi ${out.telegramSentCount ?? 0} tin Telegram).`,
          "ok",
        );
        await loadOverview();
        return;
      }
      if (wfStatus === "errored" || wfStatus === "terminated") {
        throw new Error(statusData.status?.error?.message || "Workflow gặp lỗi khi quét.");
      }
    }
    await loadOverview();
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    state.scanning = false;
    btn.disabled = false;
    spinner.hidden = true;
  }
}

function openModal(id) {
  if (id === "modal-cities") renderCitiesManager();
  if (id === "modal-settings") populateSettingsModal();
  document.getElementById(id).hidden = false;
}

function closeModal(id) {
  document.getElementById(id).hidden = true;
}

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("btn-scan-now").addEventListener("click", triggerScan);
  document.getElementById("btn-open-cities").addEventListener("click", () => openModal("modal-cities"));
  document.getElementById("btn-manage-cities-inline").addEventListener("click", () => openModal("modal-cities"));
  document.getElementById("btn-open-settings").addEventListener("click", () => openModal("modal-settings"));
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
    box.innerHTML = '<div class="muted" style="font-size:0.78rem;">Đang tìm thành phố...</div>';
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      const results = data.results || [];
      if (results.length === 0) {
        box.innerHTML = '<div class="muted" style="font-size:0.78rem;">Không tìm thấy địa điểm phù hợp.</div>';
        return;
      }
      box.innerHTML = results
        .map(
          (r, idx) => `
          <div class="city-search-item">
            <div><strong>${escapeHtml(r.name)}</strong> <span class="city-region">· ${escapeHtml(r.region)} (${r.lat.toFixed(2)}, ${r.lon.toFixed(2)})</span></div>
            <button type="button" class="btn btn-primary btn-sm" data-add-geo="${idx}">+ Thêm</button>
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
            showToast(`Đã thêm ${item.name} vào danh sách theo dõi!`, "ok");
            input.value = "";
            box.innerHTML = "";
            await loadOverview();
            renderCitiesManager();
          } catch (err) {
            showToast(err.message, "error");
            btn.disabled = false;
            btn.textContent = "+ Thêm";
          }
        });
      });
    } catch {
      box.innerHTML = '<div class="muted" style="font-size:0.78rem;">Lỗi tìm kiếm địa điểm.</div>';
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

  document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.hidden = true;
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
      showToast("Đã lưu cấu hình Telegram & Workers AI!", "ok");
      closeModal("modal-settings");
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

  loadOverview().catch((err) => {
    showToast(`Lỗi tải dữ liệu: ${err.message}`, "error");
  });
});
