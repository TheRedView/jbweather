// ===== Config =====
const DEFAULT_LOC = { name: "Chicago, IL", lat: 41.8781, lon: -87.6298 };
let unit = localStorage.getItem("wx_unit") || "F"; // F or C
let current = JSON.parse(localStorage.getItem("wx_loc") || "null") || DEFAULT_LOC;

// WMO weather code -> [emoji, label]
const WMO = {
  0:["☀️","Clear sky"],1:["🌤️","Mainly clear"],2:["⛅","Partly cloudy"],3:["☁️","Overcast"],
  45:["🌫️","Fog"],48:["🌫️","Rime fog"],
  51:["🌦️","Light drizzle"],53:["🌦️","Drizzle"],55:["🌧️","Dense drizzle"],
  56:["🌧️","Freezing drizzle"],57:["🌧️","Freezing drizzle"],
  61:["🌧️","Light rain"],63:["🌧️","Rain"],65:["🌧️","Heavy rain"],
  66:["🌧️","Freezing rain"],67:["🌧️","Freezing rain"],
  71:["🌨️","Light snow"],73:["🌨️","Snow"],75:["❄️","Heavy snow"],77:["❄️","Snow grains"],
  80:["🌦️","Rain showers"],81:["🌧️","Rain showers"],82:["⛈️","Violent showers"],
  85:["🌨️","Snow showers"],86:["❄️","Heavy snow showers"],
  95:["⛈️","Thunderstorm"],96:["⛈️","Thunderstorm + hail"],99:["⛈️","Severe thunderstorm"]
};
function wmoInfo(code){ return WMO[code] || ["❓","Unknown"]; }

function cToDisplay(c){
  if (unit === "F") return Math.round(c * 9/5 + 32);
  return Math.round(c);
}
function unitLabel(){ return "°" + unit; }

// ===== Geocoding (Open-Meteo geocoding API, no key) =====
async function geocode(query){
  // allow "lat,lon" direct input
  const m = query.match(/^\s*(-?\d+(\.\d+)?)\s*,\s*(-?\d+(\.\d+)?)\s*$/);
  if (m) {
    return { name: `${m[1]}, ${m[3]}`, lat: parseFloat(m[1]), lon: parseFloat(m[3]) };
  }
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=1&language=en&format=json`;
  const res = await fetch(url);
  const data = await res.json();
  if (!data.results || !data.results.length) throw new Error("Location not found");
  const r = data.results[0];
  const name = [r.name, r.admin1, r.country_code].filter(Boolean).join(", ");
  return { name, lat: r.latitude, lon: r.longitude };
}

// ===== Weather fetch (Open-Meteo forecast API, no key) =====
async function fetchWeather(lat, lon){
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m` +
    `&hourly=temperature_2m,weather_code,precipitation_probability` +
    `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
    `&timezone=auto&forecast_days=10&wind_speed_unit=mph`;
  const res = await fetch(url);
  if (!res.ok) throw new Error("Weather fetch failed");
  return res.json();
}

// ===== Rendering =====
function renderNow(data, locName){
  document.getElementById("locName").textContent = locName;
  const cur = data.current;
  const [icon, label] = wmoInfo(cur.weather_code);
  document.getElementById("nowTemp").textContent = cToDisplay(cur.temperature_2m) + "°";
  document.getElementById("nowCond").textContent = icon + " " + label;
  document.getElementById("nowFeels").textContent = "Feels " + cToDisplay(cur.apparent_temperature) + "°";
  document.getElementById("nowWind").textContent = Math.round(cur.wind_speed_10m) + " mph";
  document.getElementById("nowHumidity").textContent = Math.round(cur.relative_humidity_2m) + "% hum";
}

function renderHourly(data){
  const row = document.getElementById("hourlyRow");
  row.innerHTML = "";
  const hourly = data.hourly;
  const now = new Date();
  // find index of current hour
  let startIdx = 0;
  for (let i=0;i<hourly.time.length;i++){
    if (new Date(hourly.time[i]) >= now){ startIdx = i; break; }
  }
  for (let i = startIdx; i < startIdx + 24 && i < hourly.time.length; i++){
    const t = new Date(hourly.time[i]);
    const [icon] = wmoInfo(hourly.weather_code[i]);
    const div = document.createElement("div");
    div.className = "hour";
    div.innerHTML = `
      <div class="h-time">${i===startIdx ? "Now" : t.toLocaleTimeString([], {hour:"numeric"})}</div>
      <div class="h-icon">${icon}</div>
      <div class="h-temp">${cToDisplay(hourly.temperature_2m[i])}°</div>
      <div class="h-pop">${hourly.precipitation_probability[i]}%</div>
    `;
    row.appendChild(div);
  }
}

function renderDaily(data){
  const list = document.getElementById("dailyList");
  list.innerHTML = "";
  const daily = data.daily;
  for (let i = 0; i < daily.time.length; i++){
    const d = new Date(daily.time[i] + "T00:00:00");
    const [icon, label] = wmoInfo(daily.weather_code[i]);
    const dayName = i === 0 ? "Today" : d.toLocaleDateString([], {weekday:"short"});
    const row = document.createElement("div");
    row.className = "daily-row";
    row.innerHTML = `
      <div class="d-day">${dayName}</div>
      <div class="d-icon" title="${label}">${icon}</div>
      <div class="d-pop">${daily.precipitation_probability_max[i]}%</div>
      <div class="d-temps">
        <span class="lo">${cToDisplay(daily.temperature_2m_min[i])}°</span>
        <span>${cToDisplay(daily.temperature_2m_max[i])}°</span>
      </div>
    `;
    list.appendChild(row);
  }
}

// ===== Radar (RainViewer tile API + Leaflet, no key) =====
let radarFrames = [];
let radarIdx = 0;
let radarPlaying = false;
let radarTimer = null;
let radarLayerColor = 4; // color scheme for precip
let radarMap = null;
let radarTileLayer = null;
let radarMarker = null;

function radarTileUrlTemplate(frame){
  return `https://tilecache.rainviewer.com${frame.path}/256/{z}/{x}/{y}/${radarLayerColor}/1_1.png`;
}

async function loadRadarFrames(){
  const res = await fetch("https://api.rainviewer.com/public/weather-maps.json");
  const data = await res.json();
  radarFrames = [...(data.radar.past || []), ...(data.radar.nowcast || [])];
  radarIdx = data.radar.past ? data.radar.past.length - 1 : radarFrames.length - 1;
  if (radarIdx < 0) radarIdx = 0;
}

function initRadarMap(){
  const wrap = document.getElementById("radarWrap");
  if (radarMap) return; // already initialized
  wrap.innerHTML = '<div id="radarMapEl" style="width:100%;height:100%;"></div>';

  radarMap = L.map("radarMapEl", {
    zoomControl: true,
    attributionControl: true,
  }).setView([current.lat, current.lon], 7);

  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 12,
    minZoom: 3,
    attribution: '&copy; OpenStreetMap'
  }).addTo(radarMap);

  radarMarker = L.circleMarker([current.lat, current.lon], {
    radius: 7,
    color: "#ff5050",
    fillColor: "#ff5050",
    fillOpacity: 0.9,
    weight: 2
  }).addTo(radarMap);
}

function renderRadar(){
  if (!radarFrames.length){
    const wrap = document.getElementById("radarWrap");
    wrap.innerHTML = '<div class="loading">Radar unavailable</div>';
    return;
  }
  initRadarMap();

  // Re-center map on current location (handles location changes / first load timing)
  radarMap.setView([current.lat, current.lon], radarMap.getZoom() || 7);
  radarMarker.setLatLng([current.lat, current.lon]);

  const frame = radarFrames[radarIdx];
  const url = radarTileUrlTemplate(frame);

  if (radarTileLayer){
    radarMap.removeLayer(radarTileLayer);
  }
  radarTileLayer = L.tileLayer(url, {
    maxZoom: 12,
    minZoom: 3,
    opacity: 0.75
  }).addTo(radarMap);

  // give the map a moment to size correctly when switching tabs
  setTimeout(()=> radarMap.invalidateSize(), 50);

  const t = new Date(frame.time * 1000);
  document.getElementById("radarTime").textContent =
    t.toLocaleTimeString([], {hour:"numeric", minute:"2-digit"}) +
    (frame.time*1000 > Date.now() ? " (forecast)" : "");
}

function radarStep(){
  radarIdx = (radarIdx + 1) % radarFrames.length;
  renderRadar();
}

document.getElementById("radarPlay").addEventListener("click", (e)=>{
  radarPlaying = !radarPlaying;
  e.target.textContent = radarPlaying ? "⏸ Pause" : "▶ Play";
  if (radarPlaying){
    radarTimer = setInterval(radarStep, 700);
  } else {
    clearInterval(radarTimer);
  }
});

document.getElementById("radarLayer").addEventListener("click", (e)=>{
  // cycle through a couple of color schemes: 4 = original, 2 = universal blue, 8 = titan
  const schemes = [4,2,8,1];
  const idx = schemes.indexOf(radarLayerColor);
  radarLayerColor = schemes[(idx+1) % schemes.length];
  renderRadar();
});

// ===== Badge (App Badging API) =====
async function refreshBadge(){
  const status = document.getElementById("badgeStatus");
  try {
    const data = await fetchWeather(current.lat, current.lon);
    const temp = cToDisplay(data.current.temperature_2m);
    if ("setAppBadge" in navigator){
      // Badge API only supports a number — use the temperature as the badge count
      await navigator.setAppBadge(Math.max(0, temp));
      status.textContent = `Badge updated: ${temp}${unitLabel()} • ${wmoInfo(data.current.weather_code)[1]}`;
    } else {
      status.textContent = `Badging API not supported on this browser. Current: ${temp}${unitLabel()} • ${wmoInfo(data.current.weather_code)[1]}`;
    }
  } catch(e){
    status.textContent = "Could not refresh badge: " + e.message;
  }
}
document.getElementById("badgeBtn").addEventListener("click", refreshBadge);

document.getElementById("unitBtn").addEventListener("click", async ()=>{
  unit = (unit === "F") ? "C" : "F";
  localStorage.setItem("wx_unit", unit);
  await loadAll();
});

// ===== Main load =====
async function loadAll(){
  document.getElementById("locName").textContent = "Loading…";
  try {
    const data = await fetchWeather(current.lat, current.lon);
    renderNow(data, current.name);
    renderHourly(data);
    renderDaily(data);
    refreshBadge();
  } catch(e){
    document.getElementById("locName").textContent = current.name;
    document.getElementById("nowCond").textContent = "Error loading weather";
  }
}

// ===== Location controls =====
document.getElementById("goBtn").addEventListener("click", async ()=>{
  const q = document.getElementById("locInput").value.trim();
  if (!q) return;
  try {
    const loc = await geocode(q);
    current = loc;
    localStorage.setItem("wx_loc", JSON.stringify(current));
    document.getElementById("locInput").value = "";
    await loadAll();
    await loadRadarFrames();
    renderRadar();
  } catch(e){
    alert(e.message);
  }
});

document.getElementById("gpsBtn").addEventListener("click", ()=>{
  if (!navigator.geolocation){ alert("Geolocation not supported"); return; }
  navigator.geolocation.getCurrentPosition(async (pos)=>{
    current = { name: "My location", lat: pos.coords.latitude, lon: pos.coords.longitude };
    localStorage.setItem("wx_loc", JSON.stringify(current));
    await loadAll();
    await loadRadarFrames();
    renderRadar();
  }, (err)=>{
    alert("Could not get location: " + err.message);
  });
});

// ===== Nav =====
document.querySelectorAll(".nav button").forEach(btn=>{
  btn.addEventListener("click", ()=>{
    document.querySelectorAll(".nav button").forEach(b=>b.classList.remove("active"));
    document.querySelectorAll(".page").forEach(p=>p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById("page-" + btn.dataset.page).classList.add("active");
    if (btn.dataset.page === "radar" && radarFrames.length === 0){
      loadRadarFrames().then(renderRadar);
    }
  });
});

// ===== Init =====
loadAll();

// Register service worker for PWA installability
if ("serviceWorker" in navigator){
  navigator.serviceWorker.register("sw.js").catch(()=>{});
}
