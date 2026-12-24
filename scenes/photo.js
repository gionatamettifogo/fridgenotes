// FrameOS QuickJS. The provisioning CLI embeds this device's origin and key.
// Files and selection survive deep sleep. Only a swipe bypasses network sync.
let browsing = false;
function catalog() {
  try {
    const saved = JSON.parse(frameos.readAsset("index.json", { text: true }));
    if (Array.isArray(saved?.ids)) return saved;
  } catch (_) {}
  return { ids: [], selected: null };
}
function save(state) {
  if (!frameos.writeAsset("index.json", JSON.stringify(state), { text: true }))
    throw Error("Cannot save gallery index");
}
function name(id) {
  return String(id).padStart(5, "0") + ".png";
}
function image(id) {
  try {
    return id ? frameos.loadAssetImage(name(id)) : null;
  } catch (_) {
    return null;
  }
}

export function onEvent(app, context) {
  if (context?.event === "swipe" || context?.event === "button") {
    const { direction, label, action } = context.payload;
    let step;
    if (context.event === "button") {
      // FrameOS owns long presses, chords and the voice button.
      if (action !== "press" || (label !== "UP" && label !== "DOWN"))
        return false;
      step = label === "UP" ? 1 : -1;
    } else {
      if (direction !== "left" && direction !== "right") return false;
      step = direction === "right" ? 1 : -1;
    }
    const state = catalog();
    const next = state.ids[state.ids.indexOf(state.selected) + step];
    if (!next) return false;
    state.selected = next;
    save(state);
    browsing = true;
    return true;
  }
  if (app.frame.wifiRssi === null) {
    frameos.dispatch("sceneSettings", { page: "frame" });
    return false;
  }
  browsing = false;
  return true;
}

export function get(app) {
  const state = catalog();
  if (browsing) {
    browsing = false;
    const local = image(state.selected);
    if (local) return local;
  }
  const headers = {
    Authorization: "Bearer " + key,
    "Content-Type": "application/json",
  };
  const battery = app.frame.batteryPercent;
  if (typeof battery === "number" && battery >= 0)
    headers["X-Battery"] = String(Math.round(battery));
  function request(path, options) {
    const res = frameos.httpRequest(origin + "/api/v1/" + path, {
      headers,
      timeoutMs: 15000,
      ...options,
    });
    if (res.status !== 200) throw Error("Request failed: " + res.status);
    return res;
  }
  let current = null;
  try {
    const { version, photos } = JSON.parse(request("latest").body);
    const wanted = photos.map((p) => p.id);
    const start = Date.now();
    for (const id of wanted) {
      if (state.ids.includes(id)) continue;
      if (Date.now() - start > 45000) {
        // Finish a large initial backlog on the next short wake.
        frameos.setNextSleep(30);
        break;
      }
      const result = request("photos/" + name(id), {
        saveBase64Field: { field: "image", path: name(id) },
      });
      if (!result.saved) throw Error("Cannot store photo");
      state.ids.push(id);
      state.ids.sort((a, b) => b - a);
      if (id === version || !state.selected) state.selected = id;
      save(state);
    }
    current = image(state.selected);
    if (current && state.ids.includes(version)) {
      const expired = state.ids.filter((id) => !wanted.includes(id));
      if (expired.length) {
        state.ids = state.ids.filter((id) => wanted.includes(id));
        save(state);
        for (const id of expired) frameos.deleteAsset(name(id));
      }
      if (state.selected === version && state.ack !== version) {
        request("ack", { method: "POST", body: JSON.stringify({ version }) });
        state.ack = version;
        save(state);
      }
    }
  } catch (e) {
    app.log("Gallery sync: " + String(e.message));
  }
  if (!current) current = image(state.selected);
  if (current) return current;
  const offline = app.frame.wifiRssi === null;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="800">
    <rect width="480" height="800" fill="white"/>
    <path d="M210 24 L240 44 L270 24" fill="none" stroke="black" stroke-width="5"/>
    <g text-anchor="middle" fill="black">
      <text x="240" y="270" font-size="24">FRIDGE NOTES</text>
      <text x="240" y="367" font-size="38">${offline ? "Connect to Wi-Fi" : "Waiting for a photo"}</text>
      <text x="240" y="423" font-size="21">${offline ? "Swipe down to choose a network." : "Send a photo and tap to refresh."}</text>
      <text x="240" y="733" font-size="17">Swipe down for Wi-Fi settings</text>
    </g>
  </svg>`;
}
