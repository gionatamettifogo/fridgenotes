import type { Service } from "./service";

type Frames = ReturnType<Service["frames"]>;
const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function lastSeen(seen: number | null, now: number) {
  if (seen === null) return "Never checked in";
  const minutes = Math.floor((now - seen) / 60000);
  if (minutes < 1) return "Updated just now";
  const [count, unit] =
    minutes < 60
      ? [minutes, "minute"]
      : minutes < 1440
        ? [Math.floor(minutes / 60), "hour"]
        : [Math.floor(minutes / 1440), "day"];
  return `Updated ${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

export function frameSummary(
  frames: Frames,
  latest: number | null,
  now = Date.now(),
) {
  const rows = frames.map((f) => {
    const power = f.battery === null ? "" : `🔋 ${f.battery}% · `;
    const delivery =
      latest === null
        ? "No photos yet"
        : f.ack === latest
          ? `✅ Latest photo received (#${latest})`
          : `🕐 Waiting for photo #${latest}`;
    return `<b>${escapeHtml(f.name)}</b>\n${power}${lastSeen(f.seen, now)}${f.version ? " · v" + escapeHtml(f.version) : ""}\n${delivery}`;
  });
  return [
    "🖼 <b>Your frames</b>",
    ...(rows.length ? rows : ["No frames registered yet."]),
  ].join("\n\n");
}

export function renameFrame(service: Service, args: string, chat?: number) {
  const input = args.trim().replace(/\s+/gu, " ");
  const hint =
    'Use /rename Kitchen Family room. For a name with spaces, try /rename "Family room" Lounge.';
  if (!input) return hint;
  const quoted = input.match(/^"([^"]+)" (.+)$/);
  const matches = service
    .frames(chat)
    .filter((f) =>
      quoted
        ? f.name.toLowerCase() === quoted[1].toLowerCase()
        : input.toLowerCase().startsWith(f.name.toLowerCase() + " "),
    );
  if (matches.length > 1)
    return "More than one frame matches. Put the current name in double quotes.";
  const frame = matches[0];
  if (!frame) return "Check the current name in /frames. " + hint;
  const label = quoted ? quoted[2] : input.slice(frame.name.length + 1);
  if (!service.rename(frame.id, label, chat))
    return "Choose a unique name of up to 48 characters.";
  return `Renamed ${frame.name} to ${label}.`;
}
