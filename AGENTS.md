# Fridge Notes setup guide for Claude and Codex

Help the owner get one photo from Telegram onto one Sticky. Read [README.md](README.md) and [docs/diy.md](docs/diy.md) first. Use the existing scripts from the repository root. Ask only for missing decisions and never ask for passwords, tokens or private file contents in chat.

## Choose a path

- **Fridge Notes already visible** — Go straight to Wi-Fi and pairing. Do not erase or register again.
- **Hosted** — The owner needs a unique scene JSON and, for managed updates, its matching backend file from the service operator. Check filenames in `data/scenes/` without printing contents. If missing, explain how to obtain them before flashing. There is no public enrollment API. Do not create another bot, request operator SSH access or copy another device’s credentials.
- **Self-hosted** — Follow [docs/server.md](docs/server.md). The owner creates a bot with BotFather and fills in a private `.env` from `.env.example`. Preserve existing settings. Explain group privacy and the optional allowlist. Check HTTPS, the tunnel network and webhook configuration. Use one bot process. Verify `/healthz` gives 200 and anonymous `/api/v1/latest` gives 401. Register a fresh ID via `bun run frame add` on that database, or use the managed shortcut below.
- **Operator with a promoted release** — Follow [docs/updates.md](docs/updates.md). Run `scripts/register-frame.py` only for an unregistered FrameOS device. It performs registration and USB initialization together. Never run both registration paths for one device.

## USB and verification

1. Identify one device and its exact port. Check for an existing FrameOS installation. For factory firmware, explain that flashing erases data. Confirm the selected device and backup choice before writing unless already authorized. Follow the verified image and chip checks in the DIY guide. Stop on mismatch. Never flash during a documentation or code-only task.
2. Close the browser flasher and serial monitors. Recheck the port after reboot. Use `scripts/setup-frame.py` with `--initialize` only for a fresh installation. Use `--enroll` for adding managed updates to an existing installation. On interruption reuse the original files. Keep admin credentials local.
3. Have the owner enter 2.4 GHz Wi-Fi on the frame and scan the on-device QR in Telegram. Guide them through choosing the destination, confirming and naming. Do not post test photos or change group settings without authorization.
4. Verify the bot preview, center-tap refresh and `/frames` status. Ask the owner to confirm the actual display when you cannot see it. Repeat with distinct credentials per device.

## Working in this repo

- The bot and HTTP server use Bun and TypeScript in `src/`. The FrameOS scene is `scenes/photo.js`. Only outbound HTTPS is needed on frames.
- Install with `bun install --frozen-lockfile`. Run `bun run check` and `bun test` with curl and FFmpeg available. Regenerate the demo screens with `bun scripts/screens.ts`. Preview `site/index.html` locally.
- Keep `.env`, `data/`, `private-device/`, real pairing codes, photos, user names, deployment hostnames and device identifiers out of commits, screenshots and logs. Preserve third-party attribution.
- Keep scene releases immutable. For a scene change, follow the version, signing, staging and confirmation steps in the updates guide. Keep the signing key off the server.
