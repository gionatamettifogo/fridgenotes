import sharp from "sharp";

export const MAX_BYTES = 10 * 1024 * 1024;
export const fileName = (id: number) => String(id).padStart(5, "0") + ".png";
const width = 480,
  height = 800;

// Stucki error diffusion, mirrored on alternating rows to reduce directional texture.
// The SSD1677 FrameOS driver packs a one-bit panel. Send exact black and white
// so the firmware's own quantizer doesn't diffuse the image a second time.
function halftone(pixels: Buffer) {
  const values = Float32Array.from(pixels);
  const weights = [
    [0, 0, 0, 8, 4],
    [2, 4, 8, 4, 2],
    [1, 2, 4, 2, 1],
  ];
  for (let y = 0; y < height; y++) {
    const step = y % 2 ? -1 : 1;
    for (let x = step === 1 ? 0 : width - 1; x >= 0 && x < width; x += step) {
      const i = y * width + x;
      pixels[i] = values[i] >= 127.5 ? 255 : 0;
      const error = (values[i] - pixels[i]) / 42;
      for (let dy = 0; dy < 3 && y + dy < height; dy++) {
        for (let dx = dy === 0 ? 1 : -2; dx <= 2; dx++) {
          const next = x + dx * step;
          if (next >= 0 && next < width)
            values[(y + dy) * width + next] += error * weights[dy][dx + 2];
        }
      }
    }
  }
  return pixels;
}

export async function prepare(bytes: Buffer) {
  if (bytes.length > MAX_BYTES) throw Error("Image too large");
  const input = sharp(bytes, {
    limitInputPixels: 32_000_000,
    failOn: "warning",
  });
  const meta = await input.metadata();
  if (!["jpeg", "png"].includes(meta.format ?? "") || (meta.pages ?? 1) > 1)
    throw Error("Expected JPEG or PNG");
  const pixels = await input
    .rotate()
    .flatten({ background: "white" })
    .resize(width, height, {
      fit: "cover",
      position: "centre",
      kernel: "lanczos3",
    })
    .greyscale()
    .sharpen({ sigma: 0.8, m1: 0.3, m2: 1.2 })
    .raw()
    .toBuffer();
  return sharp(halftone(pixels), { raw: { width, height, channels: 1 } })
    .toColourspace("b-w")
    .png({ compressionLevel: 9 })
    .toBuffer();
}
