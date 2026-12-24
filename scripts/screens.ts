import { prepare } from "../src/photo";
// Render the production scene with a simulated device and a deliberately inert QR.
import { scene } from "../src/scene";
import sharp from "sharp";
import { encode } from "uqr";
import jsQR from "jsqr";

const demo = "https://example.invalid/demo/fridge-notes/pairing-example";
const qr = encode(demo, { border: 0, ecc: "M" }).data.map((row) =>
  row.map((bit) => (bit ? "1" : "0")).join(""),
);
const source = scene("https://example.invalid", "demo").apps.photo.sources[
  "app.ts"
];
for (const state of ["wifi", "pair", "ready"]) {
  const svg = new Function(
    "frameos",
    "app",
    source.replaceAll("export function", "function") + ";return get(app)",
  )(
    {
      listAssets: () => [],
      assetExists: () => false,
      readAsset: () => null,
      writeAsset: () => true,
      setNextSleep: () => {},
      httpRequest: (url: string) => {
        if (state === "wifi") throw Error("offline");
        const data = url.endsWith("/latest")
          ? { challenge: state === "pair" ? "demo" : undefined, photos: [] }
          : { code: "123456", bot: "example_bot", qr, poll: true };
        return { status: 200, body: JSON.stringify(data) };
      },
    },
    {
      frame: { wifiRssi: state === "wifi" ? null : -50, batteryPercent: 80 },
      log: () => {},
    },
  );
  const screen = sharp(
    Buffer.from(svg.replace("<svg ", '<svg font-family="Arial, sans-serif" ')),
  );
  if (
    state === "pair" &&
    jsQR(
      new Uint8ClampedArray(
        await screen.clone().ensureAlpha().raw().toBuffer(),
      ),
      480,
      800,
    )?.data !== demo
  )
    throw Error("Unexpected pairing link");
  await screen
    .greyscale()
    .png()
    .toFile("site/" + state + ".png");
}

const sample = await sharp("site/lake.svg").png().toBuffer();
await Bun.write("site/print.png", await prepare(sample));
