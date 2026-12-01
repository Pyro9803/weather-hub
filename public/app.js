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

const CATEGORY_TEXT = {
  STORM: "🌀 Storm / Cyclone",
  FLOOD: "🌊 Flood / Surge",
  LANDSLIDE: "⛰️ Flash Flood / Landslide",
  EARTHQUAKE: "🫨 Earthquake",
  HEAVY_RAIN: "⛈️ Heavy Rain / Storm",
  EXTREME_HEAT: "🔥 Extreme Heat",
  COLD_SURGE: "❄️ Cold Wave",
  STRONG_WIND: "💨 Strong Wind",
  AIR_QUALITY: "😷 Air Quality",
  OTHER: "⚠️ Advisory",
};

const SEVERITY_TEXT = {
  CRITICAL: "CRITICAL",
  HIGH: "HIGH",
  MODERATE: "MODERATE",
  INFO: "INFO",
};

function esc(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function fmtTime(iso) {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    return d.toLocaleString("en-US", {
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return iso;
  }
}

function showToast(msg, type = "info") {
  const el = document.getElementById("toast");
  el.textContent = msg;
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
  for (const a of state.alerts) {
    if (a.source === "OPEN_METEO") {
      const prev = alertByCity.get(a.region_or_location);
      if (!prev || a.severity === "CRITICAL" || a.severity === "HIGH") {
        alertByCity.set(a.region_or_location, a.severity);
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
      ? `<b>${esc(loc.name)}</b><br/>🌡️ ${w.temperature_c.toFixed(1)}°C · ${esc(w.weather_label)}<br/>💧 Humidity ${w.humidity_pct}% · 💨 Gusts ${w.wind_gusts_kmh.toFixed(0)} km/h<br/>😷 US AQI: ${w.us_aqi ?? "N/A"}`
      : `<b>${esc(loc.name)}</b><br/>No weather snapshot yet`;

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

  for (const a of state.alerts) {
    if (a.lat == null || a.lon == null || a.source === "OPEN_METEO") continue;
    const color =
      a.severity === "CRITICAL"
        ? "#ef4444"
        : a.severity === "HIGH"
          ? "#f97316"
          : "#eab308";

    L.circleMarker([a.lat, a.lon], {
      radius: 10,
      fillColor: color,
      color,
      weight: 2,
      fillOpacity: 0.35,
    })
      .bindPopup(`<b>[${esc(a.source)}] ${esc(a.title)}</b><br/>${esc(a.ai_summary || a.raw_summary || "")}`)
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
    ? "Workers AI enabled"
    : "Workers AI disabled";

  const tgOk = Boolean(state.telegramStatus?.hasBotToken && state.telegramStatus?.hasChatId);
  document.getElementById("kpi-tg-status").textContent = tgOk ? "Ready" : "Not linked";
  document.getElementById("kpi-tg-sub").textContent = tgOk
    ? `Min severity: >= ${state.settings?.min_telegram_severity ?? "MODERATE"}`
    : !state.telegramStatus?.hasBotToken
      ? "Set TELEGRAM_BOT_TOKEN secret"
      : "Enter Chat ID in Settings";

  const enabledCount = state.locations.filter((l) => l.enabled).length;
  document.getElementById("enabled-city-count").textContent = String(enabledCount);
}

function renderCities() {
  const container = document.getElementById("cities-grid");
  const enabled = state.locations.filter((l) => l.enabled);

  if (enabled.length === 0) {
    container.innerHTML =
      '<div class="empty-state">No locations selected. Click <strong>Locations</strong> above to add cities.</div>';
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
                <div class="city-name">${esc(loc.name)}</div>
                <div class="city-region">${esc(loc.region)}</div>
              </div>
              <span class="city-temp">--°</span>
            </div>
            <div class="city-condition">No snapshot yet — click "Scan Now"</div>
          </article>
        `;
      }

      const forecastHtml = (w.daily_forecast || [])
        .slice(0, 3)
        .map(
          (d) => `
          <div class="forecast-day">
            <span>${esc(d.date.slice(5))}</span>
            <strong>${Math.round(d.temp_min_c)}°–${Math.round(d.temp_max_c)}°</strong>
            <span>🌧️ ${d.precipitation_sum_mm.toFixed(1)}mm</span>
          </div>`,
        )
        .join("");

      const riverText =
        w.river_discharge_m3s != null ? `${w.river_discharge_m3s.toFixed(0)} m³/s` : "N/A";

      return `
        <article class="city-card">
          <div class="city-top">
            <div>
              <div class="city-name">${esc(loc.name)}</div>
              <div class="city-region">${esc(loc.region)} · ${fmtTime(w.updated_at)}</div>
            </div>
            <span class="city-temp">${w.temperature_c.toFixed(1)}°C</span>
          </div>
          <div class="city-condition">${esc(w.weather_label)} (feels like ${w.apparent_temperature_c.toFixed(1)}°C)</div>
          <div class="city-metrics">
            <div class="metric-pill">💧 Humidity: <strong>${w.humidity_pct}%</strong></div>
            <div class="metric-pill">💨 Gusts: <strong>${w.wind_gusts_kmh.toFixed(0)} km/h</strong></div>
            <div class="metric-pill">😷 US AQI: <strong>${w.us_aqi != null ? Math.round(w.us_aqi) : "N/A"}</strong></div>
            <div class="metric-pill">🌊 River: <strong>${riverText}</strong></div>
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
      '<div class="empty-state">No events match your filters. Click <strong>🔄 Scan Now</strong> to refresh live data.</div>';
    return;
  }

  list.innerHTML = filtered
    .map((a) => {
      const catText = CATEGORY_TEXT[a.category] ?? "⚠️ Advisory";
      const sevText = SEVERITY_TEXT[a.severity] ?? a.severity;
      const aiSection = a.ai_summary
        ? `<div class="ai-box">
             <span class="ai-box-label">✨ Workers AI Summary</span>
             <div>${esc(a.ai_summary)}</div>
             ${a.advice ? `<div class="ai-advice">🛡️ <strong>Guidance:</strong> ${esc(a.advice)}</div>` : ""}
           </div>`
        : `<p class="alert-summary">${esc(a.raw_summary || "")}</p>`;

      const summarizeBtn = !a.ai_summary
        ? `<button class="btn btn-ghost btn-sm" data-summarize-id="${esc(a.id)}" type="button">✨ Summarize</button>`
        : "";

      return `
        <article class="alert-card sev-${esc(a.severity)}">
          <div class="alert-meta">
            <div class="badges">
              <span class="badge badge-${esc(a.severity)}">${sevText}</span>
              <span class="badge badge-source">${esc(a.source)}</span>
              <span class="badge badge-source">${catText}</span>
              ${a.notified_telegram ? '<span class="badge badge-tg">✓ Sent to TG</span>' : ""}
            </div>
            <span class="muted">${fmtTime(a.detected_at)}</span>
          </div>
          <h3 class="alert-title">${esc(a.title)}</h3>
          ${aiSection}
          <div class="alert-footer">
            <span>📍 ${esc(a.region_or_location)}</span>
            <div class="badges">
              ${summarizeBtn}
              ${a.source_url ? `<a href="${esc(a.source_url)}" target="_blank" rel="noreferrer">Source ↗</a>` : ""}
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
      btn.textContent = "Summarizing...";
      try {
        const res = await fetch(`/api/alerts/${encodeURIComponent(id)}/summarize`, { method: "POST" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Workers AI error");
        showToast("Generated summary using Workers AI.", "ok");
        await loadOverview();
      } catch (err) {
        showToast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "✨ Summarize";
      }
    });
  });
}

function renderRuns() {
  const tbody = document.getElementById("runs-tbody");
  if (!state.runs.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted">No scan runs yet. Click "Scan Now".</td></tr>';
    return;
  }
  tbody.innerHTML = state.runs
    .map(
      (r) => `
      <tr>
        <td>${fmtTime(r.started_at)}</td>
        <td><code>${esc(r.trigger_type)}</code></td>
        <td><span class="badge ${r.status === "completed" ? "badge-tg" : r.status === "failed" ? "badge-CRITICAL" : "badge-INFO"}">${esc(r.status)}</span></td>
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
      <div class="city-mgr-row ${loc.enabled ? "enabled" : ""}" data-loc-id="${esc(loc.id)}">
        <div class="city-mgr-head">
          <div>
            <strong>${esc(loc.name)}</strong>
            <span class="city-region"> · ${esc(loc.region)} (${loc.lat.toFixed(2)}, ${loc.lon.toFixed(2)})</span>
          </div>
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:0.8rem;">
            <input type="checkbox" class="loc-toggle" ${loc.enabled ? "checked" : ""} />
            Track
          </label>
        </div>
        <div class="threshold-inputs">
          <label>Rain (mm/h)<input type="number" step="1" class="th-rain" value="${loc.thresholds.rain_threshold_mm}" /></label>
          <label>Gusts (km/h)<input type="number" step="1" class="th-wind" value="${loc.thresholds.wind_threshold_kmh}" /></label>
          <label>High (°C)<input type="number" step="0.5" class="th-high" value="${loc.thresholds.temp_high_c}" /></label>
          <label>Low (°C)<input type="number" step="0.5" class="th-low" value="${loc.thresholds.temp_low_c}" /></label>
          <label>US AQI<input type="number" step="5" class="th-aqi" value="${loc.thresholds.aqi_threshold}" /></label>
          <button type="button" class="btn btn-secondary btn-sm btn-save-loc">Save</button>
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
        if (!res.ok) throw new Error(data.error || "Failed to save location");
        row.classList.toggle("enabled", toggle.checked);
        showToast(`Updated ${data.location.name}.`, "ok");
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
    badge.textContent = "✅ TELEGRAM_BOT_TOKEN is configured";
    badge.style.color = "#86efac";
  } else {
    badge.textContent = "⚠️ TELEGRAM_BOT_TOKEN is not set";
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

  document.getElementById("last-updated-text").textContent = `Updated ${fmtTime(data.serverTime)}`;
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
    if (!res.ok) throw new Error(data.error || "Failed to start scan workflow");

    const instanceId = data.instanceId;
    showToast("Workflow scanning Open-Meteo, GDACS, USGS & NCHMF...", "info");

    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const statusRes = await fetch(`/api/scan/${encodeURIComponent(instanceId)}`);
      if (!statusRes.ok) break;
      const statusData = await statusRes.json();
      const wfStatus = statusData.status?.status;
      if (wfStatus === "complete") {
        const out = statusData.status?.output || {};
        showToast(
          `Scan complete! Checked ${out.sourcesChecked ?? "?"} sources, recorded ${out.newAlertsCount ?? 0} new events (${out.telegramSentCount ?? 0} Telegram messages sent).`,
          "ok",
        );
        await loadOverview();
        return;
      }
      if (wfStatus === "errored" || wfStatus === "terminated") {
        throw new Error(statusData.status?.error?.message || "Workflow failed during scan.");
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
    box.innerHTML = '<div class="muted" style="font-size:0.78rem;">Searching cities...</div>';
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      const results = data.results || [];
      if (results.length === 0) {
        box.innerHTML = '<div class="muted" style="font-size:0.78rem;">No matching locations found.</div>';
        return;
      }
      box.innerHTML = results
        .map(
          (r, idx) => `
          <div class="city-search-item">
            <div><strong>${esc(r.name)}</strong> <span class="city-region">· ${esc(r.region)} (${r.lat.toFixed(2)}, ${r.lon.toFixed(2)})</span></div>
            <button type="button" class="btn btn-primary btn-sm" data-add-geo="${idx}">+ Add</button>
          </div>`,
        )
        .join("");
      box.querySelectorAll("[data-add-geo]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const item = results[Number(btn.getAttribute("data-add-geo"))];
          btn.disabled = true;
          btn.textContent = "Adding...";
          try {
            const addRes = await fetch("/api/locations", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(item),
            });
            if (!addRes.ok) throw new Error("Failed to add location");
            showToast(`Added ${item.name} to monitored locations.`, "ok");
            input.value = "";
            box.innerHTML = "";
            await loadOverview();
            renderCitiesManager();
          } catch (err) {
            showToast(err.message, "error");
            btn.disabled = false;
            btn.textContent = "+ Add";
          }
        });
      });
    } catch {
      box.innerHTML = '<div class="muted" style="font-size:0.78rem;">Location search failed.</div>';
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
      if (!res.ok) throw new Error(data.error || "Failed to save settings");
      showToast("Saved Telegram & Workers AI settings.", "ok");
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
      if (!res.ok) throw new Error(data.error || "Test message failed");
      showToast(data.message, "ok");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  loadOverview().catch((err) => {
    showToast(`Failed to load dashboard: ${err.message}`, "error");
  });
});
