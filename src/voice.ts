import { InputFile, type Bot } from "grammy";

export type Source = { chatId: number; messageId: number };
export type VoiceSender = (
  source: Source,
  frame: string,
  wav: Buffer,
) => Promise<void>;

// FrameOS ESP32 records 16 kHz mono IMA ADPCM (about 8 KB/s).
export function validRecording(b: Buffer) {
  return (
    b.length > 60 &&
    b.length <= 490000 &&
    b.toString("ascii", 0, 4) === "RIFF" &&
    b.toString("ascii", 8, 16) === "WAVEfmt " &&
    b.readUInt16LE(20) === 17 &&
    b.readUInt16LE(22) === 1 &&
    b.readUInt32LE(24) === 16000
  );
}

export async function encodeVoice(wav: Buffer) {
  if (!validRecording(wav)) throw Error("Invalid recording");
  const child = Bun.spawn(
    [
      "ffmpeg",
      "-v",
      "error",
      "-nostdin",
      "-protocol_whitelist",
      "pipe",
      "-f",
      "wav",
      "-i",
      "pipe:0",
      "-map",
      "0:a:0",
      "-map_metadata",
      "-1",
      "-t",
      "60",
      "-ac",
      "1",
      "-c:a",
      "libopus",
      "-application",
      "voip",
      "-b:a",
      "24k",
      "-f",
      "ogg",
      "pipe:1",
    ],
    { stdin: wav, stdout: "pipe", stderr: "ignore" },
  );
  const timer = setTimeout(() => child.kill(), 10000);
  try {
    const audio = Buffer.from(await new Response(child.stdout).arrayBuffer());
    if (
      (await child.exited) !== 0 ||
      !audio.includes("OpusHead") ||
      audio.length < 200
    )
      throw Error("Audio encoding failed");
    return audio;
  } finally {
    clearTimeout(timer);
  }
}

export class EncodingError extends Error {}

export function telegramVoice(bot: Bot): VoiceSender {
  return async ({ chatId, messageId }, frame, wav) => {
    const audio = await encodeVoice(wav).catch(() => {
      throw new EncodingError("Audio encoding failed");
    });
    await bot.api.sendVoice(chatId, new InputFile(audio, "reply.ogg"), {
      caption: "🎙️ Voice message from " + frame,
      reply_parameters: {
        message_id: messageId,
        allow_sending_without_reply: false,
      },
    });
  };
}
