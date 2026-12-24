import source from "../scenes/photo.js" with { type: "text" };

export function scene(origin: string, key: string) {
  const config = {
    name: "Fridge Notes",
    category: "data",
    version: "2.2.0",
    fields: [],
    events: ["tap", "swipe", "button", "close"],
    permissions: ["microphone", "assets-write"],
    output: [{ name: "image", type: "image" }],
  };
  const code =
    `const origin = ${JSON.stringify(origin)}, key = ${JSON.stringify(key)};\n` +
    source;
  return {
    id: "notes",
    name: config.name,
    app: "photo",
    fields: [],
    settings: {
      execution: "interpreted",
      refreshInterval: 21600,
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
