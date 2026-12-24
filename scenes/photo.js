// FrameOS QuickJS. The provisioning CLI embeds this device's origin and key.
// Files and selection survive deep sleep. Only a swipe bypasses network sync.
let browsing = false;
let tapped = false;
// The ESP32 recorder writes to the assets root. Use the same explicit directory
// for the gallery and voice uploads so existing photos stay in place.
const folder = "scenes/notes/";
const clip = folder + "r.wav";
const recordKey = "reply";
let voice = null;
let notice = "";
let pendingLike = null;
function discardClip() {
  try {
    frameos.deleteAsset(clip);
  } catch (_) {}
}
function stopClip() {
  try {
    return frameos.stopRecord(recordKey);
  } catch (_) {
    return null;
  }
}
function cancelRecording() {
  if (voice) stopClip();
  voice = null;
  discardClip();
}
function message(title, detail, footer) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="800">
    <rect width="480" height="800" fill="white"/>
    <g text-anchor="middle" fill="black">
      <text x="240" y="215" font-size="24">FRIDGE NOTES</text>
      <text x="240" y="353" font-size="36">${title}</text>
      <text x="240" y="423" font-size="21">${detail}</text>
      <text x="240" y="548" font-size="19">${footer}</text>
    </g>
  </svg>`;
}
function voiceView(app) {
  if (voice) {
    let failure = "Recorder unavailable";
    try {
      if (voice.send) {
        failure = "Recording incomplete";
        const result = stopClip();
        if (result?.state === "done" && result.time < 0.25)
          failure = "Clip too short";
        if (result?.state !== "done" || !result.bytes || result.time < 0.25)
          throw Error("No usable recording");
        failure = "Upload not confirmed";
        const response = frameos.httpRequest(
          origin + "/api/v1/photos/" + voice.id + "/voice",
          {
            method: "POST",
            headers: {
              Authorization: "Bearer " + key,
              "Content-Type": "application/json",
            },
            body: '{"audio":"@WAV@"}',
            bodyAsset: { marker: "@WAV@", path: clip },
            timeoutMs: 30000,
          },
        );
        if (response.status !== 200) {
          failure =
            {
              400: "Invalid recording",
              401: "Check frame key",
              404: "No reply address",
              409: "Already sending",
              413: "Clip too large",
              422: "Audio encoding failed",
              502: "Telegram send failed",
              503: "Voice unavailable",
            }[response.status] || failure;
          throw Error("Upload failed");
        }
        voice = null;
        discardClip();
        notice = "Reply sent";
      } else {
        const result = frameos.record(recordKey, { to: clip, maxSeconds: 60 });
        if (!result?.id || result.state === "error")
          throw Error("Recorder unavailable");
        if (result.state === "done") {
          if (!voice.finished) voice.finished = Date.now();
          if (Date.now() - voice.finished >= 30000) {
            cancelRecording();
            notice = "Reply cancelled";
          }
        }
        if (voice) {
          frameos.setNextSleep(2);
          return message(
            voice.finished ? "Recording stopped" : "Recording · 60s max",
            "Press AI again to send",
            "Tap to cancel · Photo #" + voice.id,
          );
        }
      }
    } catch (_) {
      cancelRecording();
      notice = failure;
      app.log("Voice: " + failure);
    }
  }
  if (notice) {
    const text = notice;
    notice = "";
    browsing = true;
    frameos.setNextSleep(4);
    return message(
      text,
      text === "No reply address" ? "Only new photos support replies." : "",
      "Returning to your photo",
    );
  }
  return null;
}

function catalog() {
  try {
    const saved = JSON.parse(
      frameos.readAsset(folder + "index.json", { text: true }),
    );
    if (Array.isArray(saved?.ids)) return saved;
  } catch (_) {}
  return { ids: [], selected: null };
}
function save(state) {
  if (
    !frameos.writeAsset(folder + "index.json", JSON.stringify(state), {
      text: true,
    })
  )
    throw Error("Cannot save gallery index");
}
function name(id) {
  return folder + String(id).padStart(5, "0") + ".png";
}
function image(id) {
  try {
    return id ? frameos.loadAssetImage(name(id)) : null;
  } catch (_) {
    return null;
  }
}

export function onEvent(app, context) {
  if (context?.event === "close") {
    cancelRecording();
    notice = "";
    pendingLike = null;
    return false;
  }
  const button =
    context?.event === "button" &&
    context.payload.action === "press" &&
    (context.payload.label === "AI" || context.payload.role === "primary");
  if (voice) {
    if (context?.event === "tap") {
      cancelRecording();
      browsing = true;
      return true;
    }
    if (button) {
      voice.send = true;
      return true;
    }
    return false;
  }
  if (button) {
    const state = catalog();
    if (!state.selected || !state.replyIds?.includes(state.selected))
      notice = "No reply address";
    else {
      discardClip();
      voice = { id: state.selected };
    }
    return true;
  }
  // Portrait coordinates are 480 pixels wide. Leave the middle for sync.
  const x = context?.event === "tap" ? context.payload?.x : undefined;
  const sideTap =
    typeof x === "number" && (x < 160 || x >= 320) && catalog().selected;
  if (sideTap || context?.event === "swipe" || context?.event === "button") {
    const { direction, label, action } = context.payload;
    let step;
    if (sideTap) {
      // The gallery is ordered newest first.
      step = x < 160 ? 1 : -1;
    } else if (context.event === "button") {
      // FrameOS owns long presses and chords.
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
  if (x >= 160 && x < 320 && context.payload.y >= 640) {
    const state = catalog();
    if (state.selected) {
      if (state.replyIds?.includes(state.selected))
        pendingLike = state.selected;
      else notice = "No reply address";
      return true;
    }
  }
  if (app.frame.wifiRssi === null) {
    frameos.dispatch("sceneSettings", { page: "frame" });
    return false;
  }
  tapped = context?.event === "tap";
  browsing = false;
  return true;
}

// Center the warning at (240, 667), halfway down the lower third.
// Scaled from https://lucide.dev/icons/battery and https://lucide.dev/icons/heart
// Copyright (c) 2026 Lucide Icons and Contributors (ISC)
// Permission to use, copy, modify, and/or distribute this software for any
// purpose with or without fee is hereby granted, provided that the above
// copyright notice and this permission notice appear in all copies.
const lowBatteryIcon = `<g transform="translate(192 619.5) scale(4)" fill="white" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M22 14v-4"/>
  <rect x="2" y="6" width="16" height="12" rx="2"/>
</g>`;

const heartIcon = `<path transform="translate(192 617.5) scale(4)" fill="white" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
  d="M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5"/>`;

export function get(app) {
  const state = catalog();
  const view = renderView(app, state);
  const level = app.frame.batteryPercent;
  const low =
    typeof level === "number" && level >= 0 && level <= batteryThreshold;
  if (typeof view === "string")
    return low ? view.replace("</svg>", lowBatteryIcon + "</svg>") : view;
  if (low) frameos.draw(view, lowBatteryIcon);
  else if (state.liked?.includes(state.selected)) frameos.draw(view, heartIcon);
  return view;
}

// Integer modules and a four-module clear margin keep camera scans reliable.
function qrImage(rows) {
  if (
    !Array.isArray(rows) ||
    rows.length < 21 ||
    rows.length > 49 ||
    !rows.every(
      (row) =>
        typeof row === "string" &&
        row.length === rows.length &&
        /^[01]+$/.test(row),
    )
  )
    return "";
  const size = rows.length;
  const scale = Math.floor(380 / (size + 8));
  let path = "";
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size;) {
      if (rows[y][x] === "0") {
        x++;
        continue;
      }
      const start = x;
      while (x < size && rows[y][x] === "1") x++;
      path += "M" + start + " " + y + "h" + (x - start) + "v1H" + start + "Z";
    }
  }
  return `<path fill="black" transform="translate(${Math.round(240 - (size * scale) / 2)} ${Math.round(312 - (size * scale) / 2)}) scale(${scale})" d="${path}"/>`;
}

// Do not request a ticket until both indexed and orphaned files are gone.
function pairingScreen(state, challenge, request, refresh) {
  const paths = state.ids.map(name);
  const empty = { ids: [], selected: null, confirmed: state.confirmed };
  for (const field of Object.keys(state)) delete state[field];
  Object.assign(state, empty);
  try {
    const list = () => {
      const files = frameos.listAssets("scenes/notes", {
        strict: true,
        shallow: true,
      });
      if (!Array.isArray(files)) throw Error("Storage unavailable");
      return files.filter((p) =>
        /^scenes\/notes\/(?:[0-9]+\.png|r\.wav)$/.test(p),
      );
    };
    for (const path of [...paths, clip, ...list()]) {
      if (frameos.assetExists(path) && !frameos.deleteAsset(path))
        throw Error("Delete failed");
    }
    if (list().length) throw Error("Gallery still present");
    const previous = frameos.readAsset(folder + "index.json", { text: true });
    if (previous !== JSON.stringify(state)) save(state);
  } catch (_) {
    return message(
      "Clear failed",
      "Check storage and tap again.",
      "Keep this frame until cleared.",
    );
  }
  try {
    const { code, bot, qr, poll, expired } = JSON.parse(
      request("pair", {
        method: "POST",
        body: JSON.stringify({
          challenge,
          pollOnly: !refresh && (!revision || state.confirmed === revision),
        }),
      }).body,
    );
    if (expired) return message("Code expired", "Tap for a new QR code.", "");
    if (!/^\d{6}$/.test(code) || !/^\w{1,32}$/.test(bot))
      throw Error("Invalid code");
    if (revision && state.confirmed !== revision) {
      request("installed", {
        method: "POST",
        body: JSON.stringify({ revision }),
      });
      state.confirmed = revision;
      save(state);
    }
    if (poll) frameos.setNextSleep(10);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="800">
      <rect width="480" height="800" fill="white"/>
      <g text-anchor="middle" fill="black">
      <text x="240" y="52" font-size="18">FRIDGE NOTES</text>
      <text x="240" y="104" font-size="34">Connect this frame</text>
      ${qrImage(qr)}
      <text x="240" y="521" font-size="22">Scan with your phone</text>
      <text x="240" y="554" font-size="18">or send @${bot}</text>
      <text x="240" y="605" font-size="36">/pair ${code}</text>
      <text x="240" y="733" font-size="19">Code valid for 30 minutes</text>
      <text x="240" y="765" font-size="19">Tap to refresh or finish pairing</text>
      </g></svg>`;
  } catch (_) {
    return message(
      "Connect this frame",
      "Tap to check pairing.",
      "Wi-Fi required",
    );
  }
}

function renderView(app, state) {
  if (pendingLike) {
    const id = pendingLike;
    pendingLike = null;
    notice = "Like not confirmed";
    try {
      const result = frameos.httpRequest(
        origin + "/api/v1/photos/" + id + "/like",
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + key,
            "Content-Type": "application/json",
          },
          body: "{}",
          timeoutMs: 15000,
        },
      );
      if (result.status === 200) {
        notice = "";
        browsing = true;
        if (!state.liked) state.liked = [];
        if (!state.liked.includes(id)) {
          state.liked.push(id);
          save(state);
        }
      }
    } catch (_) {}
  }
  const panel = voiceView(app);
  if (panel) return panel;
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
  const refresh = tapped;
  tapped = false;
  let current = null;
  try {
    const { version, photos, challenge } = JSON.parse(request("latest").body);
    if (challenge) return pairingScreen(state, challenge, request, refresh);
    const wanted = photos.map((p) => p.id);
    const replyIds = photos.filter((p) => p.canReply).map((p) => p.id);
    // Keep names as data only, separate from the displayed image and voice routing.
    const senders = {};
    for (const photo of photos) {
      if (typeof photo.sender === "string") senders[photo.id] = photo.sender;
    }
    if (
      JSON.stringify(state.replyIds) !== JSON.stringify(replyIds) ||
      JSON.stringify(state.senders) !== JSON.stringify(senders)
    ) {
      state.senders = senders;
      state.replyIds = replyIds;
      save(state);
    }
    const start = Date.now();
    for (const id of wanted) {
      if (state.ids.includes(id)) continue;
      if (Date.now() - start > 45000) {
        // Finish a large initial backlog on the next short wake.
        frameos.setNextSleep(30);
        break;
      }
      const result = request("photos/" + name(id).slice(folder.length), {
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
        if (state.liked)
          state.liked = state.liked.filter((id) => wanted.includes(id));
        save(state);
        for (const id of expired) frameos.deleteAsset(name(id));
      }
      if (state.selected === version && state.ack !== version) {
        request("ack", { method: "POST", body: JSON.stringify({ version }) });
        state.ack = version;
        save(state);
      }
    }
    // Confirm only after the gallery runs, including a decode when photos exist.
    if (
      revision &&
      state.confirmed !== revision &&
      (!photos.length || current)
    ) {
      request("installed", {
        method: "POST",
        body: JSON.stringify({ revision }),
      });
      state.confirmed = revision;
      save(state);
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
      <text x="240" y="777" font-size="17">Swipe down for Wi-Fi settings</text>
    </g>
  </svg>`;
}
