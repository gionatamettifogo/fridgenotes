import source from "../scenes/photo.js" with { type: "text" };

export const release = { version: "2.4.5", source };
export const defaults = { interval: 21600, rotate: 270, threshold: 15 };

export function scene(
  origin: string,
  key: string,
  build = release,
  profile = defaults,
  revision = "",
) {
  const config = {
    name: "Fridge Notes",
    category: "data",
    version: build.version,
    fields: [],
    events: ["tap", "swipe", "button", "close"],
    permissions: ["microphone", "assets-write"],
    output: [{ name: "image", type: "image" }],
  };
  const code =
    `const origin = ${JSON.stringify(origin)}, key = ${JSON.stringify(key)};\n` +
    `const batteryThreshold = ${profile.threshold}, revision = ${JSON.stringify(revision)};\n` +
    build.source;
  return {
    id: "notes",
    name: config.name,
    app: "photo",
    fields: [],
    settings: {
      execution: "interpreted",
      refreshInterval: profile.interval,
      backgroundColor: "#ffffff",
    },
    apps: {
      photo: {
        ...config,
        sources: { "config.json": JSON.stringify(config), "app.ts": code },
      },
    },
  };
}
