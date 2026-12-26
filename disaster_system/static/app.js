const $ = id => document.getElementById(id);
const page = document.body.dataset.page;
const role = document.body.dataset.role;
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const on = (id, handler) => { if ($(id)) $(id).onclick = handler; };
const showError = error => alert(error.message || "Request failed");

async function api(url, body) {
  const isFormData = body instanceof FormData;
  const options = body === undefined ? {} : {
    method: "POST",
    headers: isFormData ? {} : {"Content-Type": "application/json"},
    body: isFormData ? body : JSON.stringify(body)
  };
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

const card = (level, html) => `<div class="card ${esc(level)}">${html}</div>`;
let checkedLocation = null;

function showRisk(result) {
  $("out").innerHTML = card(result.level, `<h2>${esc(result.area)}: ${esc(result.level)} (${esc(result.score)}/100, ${esc(result.type)})</h2>
    <p>Flood ${esc(result.flood)}, cyclone ${esc(result.cyclone)}</p><b>Why this score</b>
    <ul>${result.why.map(reason => `<li>${esc(reason.factor.replaceAll("_", " "))} = ${esc(result.weather[reason.factor])}: ${reason.effect > 0 ? "+" : ""}${esc(reason.effect)}</li>`).join("")}</ul>`);
  checkedLocation = {lat: result.lat, lon: result.lon};
  if (result.score >= 35) loadSafeAreas(result.lat, result.lon);
  else if ($("safe-areas")) $("safe-areas").innerHTML = "";
}

async function loadSafeAreas(lat, lon) {
  const box = $("safe-areas");
  if (!box) return;
  box.textContent = "Looking for mapped nearby shelters...";
  try {
    const data = await api(`/api/safe-areas?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`);
    const list = data.places.map(place => {
      const distance = place.distance_m >= 1000 ? `${(place.distance_m / 1000).toFixed(1)} km` : `${place.distance_m} m`;
      return `<li><b>${esc(place.name)}</b> (${esc(place.type)}), ${distance} away —
        <a target="_blank" rel="noopener" href="https://www.openstreetmap.org/?mlat=${encodeURIComponent(place.lat)}&mlon=${encodeURIComponent(place.lon)}#map=17/${encodeURIComponent(place.lat)}/${encodeURIComponent(place.lon)}">map</a></li>`;
    }).join("");
    box.innerHTML = `<h3>Nearby mapped shelters / assembly points</h3>${list ? `<ul>${list}</ul>` : "<p>No mapped shelter found nearby.</p>"}
      <p class="notice">${esc(data.notice)}</p>`;
  } catch (error) {
    box.textContent = error.message;
  }
}

async function checkArea(url) {
  try { showRisk(await api(url)); }
  catch (error) { showError(error); }
}

on("go", () => checkArea(`/api/check?area=${encodeURIComponent($("area").value)}`));
const locate = callback => {
  if (!navigator.geolocation) return alert("Location is not available in this browser.");
  navigator.geolocation.getCurrentPosition(
    position => callback(position.coords.latitude, position.coords.longitude),
    () => alert("Allow location access to use this feature."),
    {enableHighAccuracy: true, timeout: 15000}
  );
};
on("gps", () => locate((lat, lon) => checkArea(`/api/check?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`)));

on("send", () => {
  const sendReport = async (lat, lon) => {
    try {
      const form = new FormData();
      form.append("text", $("text").value);
      if (lat != null && lon != null) {
        form.append("lat", lat);
        form.append("lon", lon);
      }
      const files = Array.from($("media").files || []);
      files.forEach(file => form.append("media", file));
      await api("/api/report", form);
      $("report-status").textContent = `Report sent to the admin with ${files.length} attachment${files.length === 1 ? "" : "s"}.`;
      $("text").value = "";
      $("media").value = "";
    } catch (error) {
      $("report-status").textContent = error.message;
    }
  };
  if (!navigator.geolocation) return sendReport(null, null);
  navigator.geolocation.getCurrentPosition(
    position => sendReport(position.coords.latitude, position.coords.longitude),
    () => sendReport(null, null),
    {enableHighAccuracy: true, timeout: 15000}
  );
});

if (page === "signin") {
  document.querySelectorAll("[data-auth]").forEach(button => button.onclick = async () => {
    const mode = button.dataset.auth;
    try {
      await api("/api/auth", {
        mode,
        name: $("name").value,
        password: $("pw").value,
        phone: $("phone")?.value || "",
        sms_opt_in: $("sms-consent")?.checked || false
      });
      location.href = "/";
    } catch (error) {
      $("auth-error").textContent = error.message;
    }
  });
  document.querySelectorAll("[data-auth]").forEach(button => button.addEventListener("click", () => {
    const registering = button.dataset.auth === "register";
    $("auth-title").textContent = registering ? "Register as a citizen" : "Sign in";
    $("register-fields").hidden = !registering;
  }, {capture: true}));
  $("pw").autocomplete = "current-password";
}

on("sim", async () => {
  try {
    const keys = "area lat lon rain_mm wind_kmh pressure_hpa humidity elevation_m".split(" ");
    showRisk(await api("/api/simulate", Object.fromEntries(keys.map(key => [key, $(key).value]))));
  } catch (error) { showError(error); }
});
on("stock", async () => {
  try {
    await api("/api/resource", {item: $("item").value, quantity: $("qty").value});
    alert("Stock saved.");
  } catch (error) { showError(error); }
});

let trackingWatch = null;
on("track", () => {
  if (!navigator.geolocation) return alert("Location is not available in this browser.");
  if (trackingWatch !== null) {
    navigator.geolocation.clearWatch(trackingWatch);
    trackingWatch = null;
    $("track").textContent = "Start sharing location";
    $("tracking-status").textContent = "Location sharing stopped.";
    return;
  }
  const teamName = $("team").value;
  if (!teamName) return alert("Select a registered rescue team first.");
  trackingWatch = navigator.geolocation.watchPosition(async position => {
    try {
      await api("/api/team", {
        name: teamName,
        lat: position.coords.latitude,
        lon: position.coords.longitude
      });
      $("tracking-status").textContent = `Location updated at ${new Date().toLocaleTimeString()}.`;
    } catch (error) {
      $("tracking-status").textContent = error.message;
    }
  }, () => {
    $("tracking-status").textContent = "Could not read device location. Check permission and try again.";
  }, {enableHighAccuracy: true, maximumAge: 10000, timeout: 15000});
  $("track").textContent = "Stop sharing location";
  $("tracking-status").textContent = "Sharing location while this page remains open.";
});

async function loadTeamRoster() {
  const selector = $("team");
  if (!selector) return;
  try {
    const teams = await api("/api/data/team");
    selector.innerHTML = `<option value="">Select a registered team</option>` +
      teams.map(team => `<option value="${esc(team.name)}">${esc(team.name)}${team.lat == null ? " (awaiting location)" : " (tracking)"}</option>`).join("");
  } catch (error) {
    $("tracking-status").textContent = error.message;
  }
}
loadTeamRoster();

on("register-team", async () => {
  const status = $("team-register-status");
  try {
    await api("/api/team/register", {name: $("new-team").value});
    status.textContent = "Rescue team registered. You can now assign it to a report.";
    $("new-team").value = "";
    await loadTeamRoster();
  } catch (error) {
    status.textContent = error.message;
  }
});

on("send-alert", async () => {
  const status = $("notify-status");
  status.textContent = "Sending alert...";
  try {
    const result = await api("/api/notify", {
      area: $("alert-area").value,
      level: $("alert-level").value,
      message: $("alert-message").value,
      channel: $("alert-channel").value
    });
    status.textContent = result.recipients
      ? `Alert sent. ${result.sent} SMS delivered to opted-in citizens.`
      : "Alert published to voice/vibration-enabled browsers.";
    $("alert-message").value = "";
  } catch (error) {
    status.textContent = error.message;
  }
});

let armed = false;
const lastAlertKey = `lastAlertId:${role || "guest"}`;
const lastPrivateAlertKey = `lastPrivateAlertId:${role || "guest"}:${document.body.dataset.user || ""}`;
let lastAlertId = Number(localStorage.getItem(lastAlertKey) || localStorage.getItem("lastAlertId") || 0);
let lastPrivateAlertId = Number(localStorage.getItem(lastPrivateAlertKey) || 0);
on("arm", async () => {
  navigator.vibrate?.(200);
  if (window.speechSynthesis) {
    window.speechSynthesis.speak(new SpeechSynthesisUtterance("Voice and vibration alerts are on."));
  }
  try {
    const alerts = await api("/api/data/alert");
    const latestBroadcastId = alerts
      .filter(alert => !alert.recipient)
      .reduce((latest, alert) => Math.max(latest, Number(alert.id)), lastAlertId);
    lastAlertId = Math.max(lastAlertId, latestBroadcastId);
    localStorage.setItem(lastAlertKey, String(lastAlertId));
    armed = true;
    $("arm").textContent = "Voice and vibration alerts enabled for this page";
  } catch (error) { showError(error); }
});

async function pollAlerts() {
  if (!$("banner")) return;
  try {
    const alerts = await api("/api/data/alert");
    const latest = alerts[0];
    if (!latest) return;
    $("banner").textContent = `${latest.time}: ${latest.message}`;
    if (!armed) {
      lastAlertId = alerts
        .filter(alert => !alert.recipient)
        .reduce((last, alert) => Math.max(last, Number(alert.id)), lastAlertId);
      localStorage.setItem(lastAlertKey, String(lastAlertId));
      return;
    }
    const pending = alerts
      .filter(alert => Number(alert.id) > (alert.recipient ? lastPrivateAlertId : lastAlertId))
      .sort((a, b) => Number(a.id) - Number(b.id));
    for (const alert of pending) {
      if (alert.recipient) {
        lastPrivateAlertId = Number(alert.id);
        localStorage.setItem(lastPrivateAlertKey, String(lastPrivateAlertId));
      } else {
        lastAlertId = Number(alert.id);
        localStorage.setItem(lastAlertKey, String(lastAlertId));
      }
      if (alert.channel === "sms") continue;
      navigator.vibrate?.([500, 200, 500, 200, 500]);
      const speak = () => {
        if (window.speechSynthesis) window.speechSynthesis.speak(new SpeechSynthesisUtterance(alert.message));
      };
      try {
        const response = await fetch(`/api/voice?alert_id=${encodeURIComponent(alert.id)}`);
        if (response.ok) {
          const audio = new Audio(URL.createObjectURL(await response.blob()));
          audio.onended = () => URL.revokeObjectURL(audio.src);
          await audio.play();
        } else {
          speak();
        }
      } catch {
        speak();
      }
    }
  } catch (error) {
    console.error(error);
  }
}
pollAlerts();
setInterval(pollAlerts, 10000);

async function loadList() {
  try {
    if (page === "alerts" || page === "history") {
      const data = await api("/api/data/" + (page === "alerts" ? "alert" : "history"));
      $("list").innerHTML = data.map(item => card(item.level || "", `${esc(item.time)} <b>${esc(item.area)}</b>
        ${esc(item.message || `${item.type} ${item.score}/100`)}`)).join("") || "Nothing here yet.";
    }
    if (page === "resources") {
      const data = await api("/api/allocate");
      const keys = ["priority", "area", "score", ...Object.keys(data.stock)];
      $("list").innerHTML = `<p><b>Available:</b> ${Object.entries(data.stock).map(([key, value]) => `${esc(key)} ${esc(value)}`).join(", ")}</p>
        <table><tr>${keys.map(key => `<th>${esc(key)}</th>`).join("")}</tr>
        ${data.plan.map(row => `<tr>${keys.map(key => `<td>${esc(row[key])}</td>`).join("")}</tr>`).join("")}</table>`;
    }
    if (page === "reports" && role === "admin") {
      const reports = await api("/api/data/report");
      const teams = await api("/api/data/team");
      $("list").innerHTML = reports.map(item => {
        const media = (item.media || []).map(file => {
          const url = `/api/report/${encodeURIComponent(item.id)}/media/${encodeURIComponent(file.filename)}`;
          return file.type.startsWith("image/")
            ? `<a href="${url}" target="_blank" rel="noopener"><img class="report-media" src="${url}" alt="${esc(file.name)}"></a>`
            : `<video class="report-media" controls preload="metadata"><source src="${url}" type="${esc(file.type)}"></video>`;
        }).join("");
        return card("High", `<p>${esc(item.time)} <b>${esc(item.by)}</b>: ${esc(item.text)}</p>
        ${media ? `<div class="report-attachments">${media}</div>` : ""}
        <p>Location: ${esc(item.lat ?? "not provided")}, ${esc(item.lon ?? "not provided")}</p>
        ${teams.length ? "" : "<p>Register a rescue team in Operations before assigning one.</p>"}
        <label>Assign rescue team
          <select id="assign-team-${esc(item.id)}">
            <option value="">Select a registered team</option>
            ${teams.map(team => `<option value="${esc(team.name)}" ${item.assignment?.team_name === team.name ? "selected" : ""}>${esc(team.name)}</option>`).join("")}
          </select>
        </label>
        <button data-assign-report="${esc(item.id)}" ${teams.length ? "" : "disabled"}>Assign team</button>
        <p id="assign-status-${esc(item.id)}" role="status"></p>
        <label>Private voice reply<textarea id="reply-${esc(item.id)}" maxlength="500" placeholder="Type a message for this citizen"></textarea></label>
        <button data-send-report-reply="${esc(item.id)}">Send voice reply to ${esc(item.by)}</button>
        <p id="reply-status-${esc(item.id)}" role="status"></p>`);
      }).join("") || "No reports yet.";
      document.querySelectorAll("[data-assign-report]").forEach(button => button.onclick = async () => {
        const reportId = button.dataset.assignReport;
        const status = $(`assign-status-${reportId}`);
        status.textContent = "Assigning team...";
        try {
          const result = await api(`/api/report/${encodeURIComponent(reportId)}/assign`, {
            team_name: $(`assign-team-${reportId}`).value
          });
          status.textContent = `${result.team_name} assigned. The citizen can now track this team.`;
        } catch (error) {
          status.textContent = error.message;
        }
      });
      document.querySelectorAll("[data-send-report-reply]").forEach(button => button.onclick = async () => {
        const reportId = button.dataset.sendReportReply;
        const status = $(`reply-status-${reportId}`);
        status.textContent = "Sending private voice reply...";
        try {
          await api(`/api/report/${encodeURIComponent(reportId)}/reply`, {
            message: $(`reply-${reportId}`).value
          });
          status.textContent = `Private voice reply queued for ${button.textContent.replace("Send voice reply to ", "")}.`;
          $(`reply-${reportId}`).value = "";
        } catch (error) {
          status.textContent = error.message;
        }
      });
    }
  } catch (error) {
    const target = $("list");
    if (target) target.textContent = error.message;
  }
}
loadList();

if ($("map") && window.L) {
  const map = L.map("map").setView([17.7, 82.5], 6);
  const layer = L.layerGroup().addTo(map);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {attribution: "© OpenStreetMap"}).addTo(map);
  const drawMap = async () => {
    try {
      const history = await api("/api/data/history");
      const latestByArea = {};
      history.forEach(item => { if (!latestByArea[item.area]) latestByArea[item.area] = item; });
      layer.clearLayers();
      Object.values(latestByArea).forEach(item => {
        L.circleMarker([item.lat, item.lon], {
          radius: 14,
          color: {Low: "green", Moderate: "#e6c200", High: "orange", Severe: "red"}[item.level] || "#345"
        }).bindPopup(esc(`${item.area}: ${item.level} ${item.score}/100`)).addTo(layer);
      });
      const teams = await api("/api/data/team");
      teams.filter(team => team.lat != null && team.lon != null &&
        Number.isFinite(Number(team.lat)) && Number.isFinite(Number(team.lon)))
        .forEach(team => L.marker([team.lat, team.lon])
        .bindPopup(esc(`${team.name} — updated ${team.time}`)).addTo(layer));
      if ($("assigned-teams")) {
        const assignments = await api("/api/my/assignments");
        $("assigned-teams").innerHTML = assignments.map(item => {
          const hasLocation = item.team_lat != null && item.team_lon != null;
          const location = hasLocation
            ? `Live location: ${esc(item.team_lat)}, ${esc(item.team_lon)} (updated ${esc(item.team_updated_at || item.time)})`
            : "Waiting for this team to share its location.";
          return card("", `<b>${esc(item.team_name)}</b> assigned to report #${esc(item.report_id)}. ${location}`);
        }).join("") || "No rescue team has been assigned to your reports yet.";
      }
      if (page === "dashboard" && $("stats")) {
        const areas = Object.values(latestByArea);
        $("stats").innerHTML = card("", `Areas checked: ${areas.length}. High or severe: ${areas.filter(item => item.score >= 55).length}. Rescue teams visible: ${teams.length}.`);
        const allocation = await api("/api/allocate");
        const keys = ["priority", "area", "score", ...Object.keys(allocation.stock)];
        $("allocation").innerHTML = `<table><tr>${keys.map(key => `<th>${esc(key)}</th>`).join("")}</tr>
          ${allocation.plan.map(row => `<tr>${keys.map(key => `<td>${esc(row[key])}</td>`).join("")}</tr>`).join("")}</table>
          ${allocation.plan.length ? "" : "<p>No areas currently meet the allocation risk threshold.</p>"}`;
      }
    } catch (error) {
      if ($("stats")) $("stats").textContent = error.message;
    }
  };
  drawMap();
  setInterval(drawMap, 10000);
}

function initFloodAnimation() {
  const canvas = $("flood-animation");
  if (!canvas) return;
  const context = canvas.getContext("2d");
  if (!context) return;

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let width = 0;
  let height = 0;
  let pixelRatio = 1;
  let elapsed = 0;
  let lastFrame = 0;
  let frameId = 0;
  let visible = true;
  let rain = [];

  const makeRain = () => {
    rain = Array.from({length: Math.max(70, Math.round(width / 4.5))}, () => ({
      x: Math.random() * width,
      y: Math.random() * height * .78,
      length: 10 + Math.random() * 15,
      speed: 240 + Math.random() * 300,
      drift: -24 - Math.random() * 28,
      opacity: .16 + Math.random() * .42
    }));
  };

  const drawCloud = (x, y, scale, opacity) => {
    context.save();
    context.globalAlpha = opacity;
    const cloudFill = context.createLinearGradient(0, y - 34 * scale, 0, y + 34 * scale);
    cloudFill.addColorStop(0, "#607b8b");
    cloudFill.addColorStop(1, "#263e51");
    context.fillStyle = cloudFill;
    context.beginPath();
    context.ellipse(x, y + 13 * scale, 61 * scale, 25 * scale, 0, 0, Math.PI * 2);
    context.ellipse(x - 31 * scale, y + 4 * scale, 34 * scale, 30 * scale, 0, 0, Math.PI * 2);
    context.ellipse(x + 2 * scale, y - 11 * scale, 42 * scale, 39 * scale, 0, 0, Math.PI * 2);
    context.ellipse(x + 37 * scale, y + 2 * scale, 36 * scale, 29 * scale, 0, 0, Math.PI * 2);
    context.fill();
    context.restore();
  };

  const drawRidge = (baseY, heightScale, color, phase) => {
    context.beginPath();
    context.moveTo(0, baseY);
    for (let x = 0; x <= width + 20; x += Math.max(35, width / 12)) {
      const y = baseY - (16 + Math.sin(x * .012 + phase) * 13) * heightScale;
      context.lineTo(x, y);
    }
    context.lineTo(width, height);
    context.lineTo(0, height);
    context.closePath();
    context.fillStyle = color;
    context.fill();
  };

  const drawHouse = (x, groundY, scale) => {
    const houseWidth = 91 * scale;
    const houseHeight = 75 * scale;
    context.save();
    context.translate(x, groundY);
    context.fillStyle = "rgba(12, 39, 50, .22)";
    context.beginPath();
    context.ellipse(0, 1 * scale, 69 * scale, 10 * scale, 0, 0, Math.PI * 2);
    context.fill();

    context.fillStyle = "#d5b17b";
    context.fillRect(-houseWidth * .38, -houseHeight * .42, houseWidth * .12, houseHeight * .42);
    context.fillRect(houseWidth * .26, -houseHeight * .42, houseWidth * .12, houseHeight * .42);

    context.fillStyle = "#f4ead4";
    context.fillRect(-houseWidth / 2, -houseHeight * .74, houseWidth, houseHeight * .74);
    context.beginPath();
    context.moveTo(-houseWidth * .62, -houseHeight * .72);
    context.lineTo(0, -houseHeight * 1.24);
    context.lineTo(houseWidth * .62, -houseHeight * .72);
    context.closePath();
    context.fillStyle = "#7b5145";
    context.fill();

    context.fillStyle = "#9ed3d9";
    context.fillRect(-houseWidth * .34, -houseHeight * .55, houseWidth * .18, houseHeight * .2);
    context.fillRect(houseWidth * .16, -houseHeight * .55, houseWidth * .18, houseHeight * .2);
    context.fillStyle = "#8b684d";
    context.fillRect(-houseWidth * .08, -houseHeight * .34, houseWidth * .2, houseHeight * .34);
    context.restore();
  };

  const drawBoat = (x, y, scale) => {
    context.save();
    context.translate(x, y);
    context.scale(scale, scale);
    context.fillStyle = "rgba(5, 37, 54, .24)";
    context.beginPath();
    context.ellipse(0, 9, 40, 6, 0, 0, Math.PI * 2);
    context.fill();

    context.beginPath();
    context.moveTo(-39, -2);
    context.lineTo(38, -2);
    context.lineTo(25, 13);
    context.lineTo(-25, 13);
    context.closePath();
    context.fillStyle = "#f28a50";
    context.fill();
    context.fillStyle = "#fff4df";
    context.fillRect(-12, -18, 26, 16);
    context.fillStyle = "#d94d3f";
    context.fillRect(-4, -15, 9, 10);
    context.fillStyle = "#fff";
    context.fillRect(-1, -14, 3, 8);
    context.fillRect(-3, -11, 7, 2);
    context.restore();
  };

  const drawScene = (time, delta) => {
    if (!width || !height) return;
    const waterLevel = height * (.69 - .1 * Math.sin(time * .22));
    const sky = context.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, "#263d53");
    sky.addColorStop(.47, "#587f91");
    sky.addColorStop(1, "#b5d1ce");
    context.fillStyle = sky;
    context.fillRect(0, 0, width, height);

    const horizonGlow = context.createRadialGradient(width * .78, height * .39, 3, width * .78, height * .39, width * .42);
    horizonGlow.addColorStop(0, "rgba(247, 205, 137, .32)");
    horizonGlow.addColorStop(1, "rgba(247, 205, 137, 0)");
    context.fillStyle = horizonGlow;
    context.fillRect(0, 0, width, height);

    const cloudDrift = (time * 13) % (width + 280) - 140;
    drawCloud(cloudDrift, height * .21, .94, .94);
    drawCloud((cloudDrift + width * .64 + 280) % (width + 280) - 140, height * .29, 1.12, .9);
    drawCloud(width * .82 + Math.sin(time * .12) * 18, height * .17, .7, .66);

    context.save();
    context.lineWidth = 1.25;
    for (const drop of rain) {
      if (delta) {
        drop.y += drop.speed * delta;
        drop.x += drop.drift * delta;
        if (drop.y > waterLevel || drop.x < -25) {
          drop.x = Math.random() * (width + 25);
          drop.y = -Math.random() * height * .45;
        }
      }
      context.strokeStyle = `rgba(218, 241, 249, ${drop.opacity})`;
      context.beginPath();
      context.moveTo(drop.x, drop.y);
      context.lineTo(drop.x + drop.drift * .035, drop.y + drop.length);
      context.stroke();
    }
    context.restore();

    drawRidge(height * .76, .9, "#739b91", 0);
    drawRidge(height * .79, .64, "#527d78", 2);
    const houseScale = Math.min(1, width / 540);
    drawHouse(width * .28, height * .78, houseScale);

    context.beginPath();
    context.moveTo(0, height);
    context.lineTo(0, waterLevel);
    for (let x = 0; x <= width + 8; x += 8) {
      context.lineTo(x, waterLevel + Math.sin(x * .025 + time * 1.6) * 4 + Math.sin(x * .011 - time) * 3);
    }
    context.lineTo(width, height);
    context.closePath();
    const water = context.createLinearGradient(0, waterLevel, 0, height);
    water.addColorStop(0, "#55bdc2");
    water.addColorStop(.22, "#248fa4");
    water.addColorStop(1, "#12516f");
    context.fillStyle = water;
    context.fill();

    context.save();
    context.lineWidth = 2;
    for (let row = 0; row < 5; row++) {
      const y = waterLevel + 15 + row * 19;
      const offset = (time * (22 + row * 5) * (row % 2 ? -1 : 1)) % (width + 70);
      context.strokeStyle = `rgba(223, 250, 244, ${.34 - row * .045})`;
      context.beginPath();
      for (let x = -70; x <= width + 80; x += 7) {
        const waveX = x + offset;
        const waveY = y + Math.sin((x + offset) * .022 + row) * 3;
        if (x === -70) context.moveTo(waveX, waveY);
        else context.lineTo(waveX, waveY);
      }
      context.stroke();
    }
    context.restore();

    const boatScale = Math.max(.72, Math.min(1, width / 800));
    const boatX = width * (.68 + Math.sin(time * .13) * .11);
    const boatY = waterLevel + 34 + Math.sin(time * 1.1) * 3;
    drawBoat(boatX, boatY, boatScale);
  };

  const resize = () => {
    const bounds = canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    width = bounds.width;
    height = bounds.height;
    pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    makeRain();
    drawScene(elapsed, 0);
  };

  const animate = timestamp => {
    if (!visible || reducedMotion.matches || document.visibilityState === "hidden") {
      frameId = 0;
      return;
    }
    const delta = lastFrame ? Math.min((timestamp - lastFrame) / 1000, .05) : 0;
    lastFrame = timestamp;
    elapsed += delta;
    drawScene(elapsed, delta);
    frameId = window.requestAnimationFrame(animate);
  };

  const start = () => {
    if (reducedMotion.matches) {
      drawScene(elapsed, 0);
      return;
    }
    if (!frameId && visible && document.visibilityState !== "hidden") {
      lastFrame = 0;
      frameId = window.requestAnimationFrame(animate);
    }
  };

  const stop = () => {
    if (frameId) window.cancelAnimationFrame(frameId);
    frameId = 0;
    lastFrame = 0;
  };

  resize();
  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(entries => {
      visible = entries[0].isIntersecting;
      if (visible) start();
      else stop();
    });
    observer.observe(canvas);
  }
  window.addEventListener("resize", resize);
  document.addEventListener("visibilitychange", () => visible ? start() : stop());
  if (reducedMotion.addEventListener) reducedMotion.addEventListener("change", () => reducedMotion.matches ? stop() : start());
  else reducedMotion.addListener(() => reducedMotion.matches ? stop() : start());
  start();
}

initFloodAnimation();
