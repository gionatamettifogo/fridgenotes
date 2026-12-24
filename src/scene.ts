import source from "../scenes/photo.js" with { type: "text" };

export function scene(origin: string, key: string) {
  const config = {
    name: "Fridge Notes",
    category: "data",
    version: "1.0.0",
    fields: [],
    events: ["tap"],
    output: [{ name: "image", type: "image" }],
  };
  const code =
    `const origin = ${JSON.stringify(origin)}, key = ${JSON.stringify(key)};\n` +
    source;
  return {
    id: "fridge-notes",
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
