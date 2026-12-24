// Runs synchronously in FrameOS QuickJS. The provisioning CLI supplies origin and key.
export function onEvent(app) {
  if (app.frame.wifiRssi === null) {
    frameos.dispatch("sceneSettings", { page: "frame" });
    return false;
  }
  return true;
}

export function get(app) {
  const headers = {
    Authorization: "Bearer " + key,
    "Content-Type": "application/json",
  };
  const battery = app.frame.batteryPercent;
  if (typeof battery === "number" && battery >= 0)
    headers["X-Battery"] = String(Math.round(battery));

  function request(path, options) {
    const response = frameos.httpRequest(origin + "/api/v1/" + path, {
      headers,
      timeoutMs: 12000,
      ...options,
    });
    if (response.status !== 200) throw Error("Frame service unavailable");
    return response;
  }

  let state = null;
  let image = null;
  try {
    state = JSON.parse(frameos.readAsset("current.json", { text: true }));
  } catch (_) {}
  try {
    const version = JSON.parse(request("latest").body).version;
    if (version && version !== state?.version) {
      // Only switch slots after the new image decodes successfully.
      const path = state?.path === "a.png" ? "b.png" : "a.png";
      const result = request("photos/" + version, {
        saveBase64Field: { field: "image", path },
      });
      if (!result.saved) throw Error("Download failed");
      image = frameos.loadAssetImage(path);
      if (!image) throw Error("Decode failed");
      if (
        !frameos.writeAsset("current.json", JSON.stringify({ version, path }), {
          text: true,
        })
      )
        throw Error("Storage failed");
    } else if (state) {
      image = frameos.loadAssetImage(state.path);
    }
    // Acknowledge a decoded image, including a previous load whose ack was lost.
    if (image && version)
      request("ack", { method: "POST", body: JSON.stringify({ version }) });
  } catch (_) {
    app.log("Could not complete sync. Retrying on next wake.");
  }
  if (!image && state) {
    try {
      image = frameos.loadAssetImage(state.path);
    } catch (_) {}
  }
  if (image) return image;
  const offline = app.frame.wifiRssi === null;
  const title = offline ? "Connect to Wi-Fi" : "Waiting for a photo";
  const detail = offline
    ? "Swipe down to choose a network and enter its password."
    : "Send a photo to the Telegram bot and tap to refresh.";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="480">
    <rect width="800" height="480" fill="white"/>
    <path d="M370 22 L400 42 L430 22" fill="none" stroke="black" stroke-width="5"/>
    <g text-anchor="middle" fill="black">
      <text x="400" y="146" font-size="26">FRIDGE NOTES</text>
      <text x="400" y="238" font-size="54">${title}</text>
      <text x="400" y="302" font-size="24">${detail}</text>
      <text x="400" y="424" font-size="20">${offline ? "Tap for Wi-Fi settings" : "Swipe down for Wi-Fi settings"}</text>
    </g>
  </svg>`;
}
