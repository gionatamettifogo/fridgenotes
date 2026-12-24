# Run your own service

1. Open [BotFather](https://t.me/BotFather), send `/newbot` and follow the prompts. Keep the token in the server’s `.env`. Never send it to a frame.
2. For ordinary group photos, turn off privacy with `/setprivacy` and re-add the bot if needed. This lets it receive ordinary group messages. Fridge Notes ignores ordinary text. With [privacy mode](https://core.telegram.org/bots/features#privacy-mode) on, reply to the bot’s `/help` message with a photo. Allow text, photos, voice messages and heart reactions.
3. For frames on different networks, follow [Always-on deployment](#always-on-deployment). For local development, follow the next section.

## Development

Use Bun 1.4.4 or compatible and FFmpeg with libopus (included in the Docker image). Run `bun install --frozen-lockfile`. On a fresh checkout copy .env.example to .env and keep it private. Set TELEGRAM_BOT_TOKEN, then run `bun run start`. Only one process should poll the bot. Without a token the HTTP service still runs.

**An empty TELEGRAM_ALLOWED_USER_IDS allows people to manage and publish to frames in their own chats.** To restrict access, send /whoami and enter comma-separated numeric IDs in that setting. Local edits take effect on the next message. Restart after changing the token. Docker Compose reads environment variables at container creation, so repeat `docker compose up -d` after editing .env.

Send a photo or JPEG/PNG document up to 10 MiB and 32 megapixels. /frames shows the last confirmed app version when available, last check-in, battery when reported and whether the frame decoded the latest image. “Latest photo received” means the scene decoded the image. It cannot confirm the physical panel refresh. The bot replies to the original message with the processed photo and publication caption. Telegram may recompress that preview. The server auto-orients, flattens transparency on white, center-crops to fill 480 × 800 without stretching and applies serpentine Stucki error diffusion for the monochrome FrameOS driver. The frame gets the lossless PNG.

Run `bun run check` and `bun test` (requires curl). Tests simulate Telegram and frame APIs without contacting Telegram or changing your database.

## Network topology

```mermaid
flowchart LR
  Telegram -->|POST /telegram/webhook| Edge[HTTPS hostname]
  Frames[Independent Wi-Fi frames] -->|GET latest and photo, POST ack| Edge
  Frames -->|FrameOS update checks and app confirmations| Edge
  Edge -->|Cloudflare Tunnel| Connector[Outbound connector]
  Connector -->|Private Docker network| App[Fridge Notes on port 38123]
  App --> DB[(SQLite volume)]
  App -->|Download photos and send replies| Telegram
```

A single application instance handles both protocols. The tunnel connector and application share an external Docker network. No host port is published. Frames on different networks need only outbound HTTPS. The server never connects to a frame. Avoid cache rules, interactive login and browser challenges on these machine endpoints.

| Route | Authorization | Purpose |
| --- | --- | --- |
| GET /healthz | Public | Basic process liveness |
| POST /telegram/webhook | Telegram secret header | Messages, pairing buttons and membership changes, serialized with duplicate suppression |
| POST /api/v1/pair | Unpaired frame credential and current challenge | Issue a temporary QR code and numeric fallback after cache cleanup |
| GET /api/v1/latest | Device bearer credential | Return this frame’s gallery or a cleanup challenge |
| GET /api/v1/photos/{version} | Device bearer credential | Download a base64 PNG as JSON |
| POST /api/v1/photos/{version}/like | Device bearer credential | React to the original Telegram message |
| POST /api/v1/photos/{version}/voice | Device bearer credential | Send a WAV voice reply for the selected photo |
| POST /api/v1/ack | Device bearer credential | Record decoded version |
| POST /api/v1/installed | Device bearer credential | Confirm a specific app revision after gallery sync |
| GET /api/frames/{id}/embedded/{scenes,settings} | Separate FrameOS bearer credential | Conditional app and rotation downloads |
| POST /api/frames/{id}/embedded/{commands,image} | Separate FrameOS bearer credential | Compare revisions and discard automatic display previews |

## Always-on deployment

1. On the host, create a private .env from .env.example. Set PUBLIC_BASE_URL to an HTTPS origin without a trailing slash, e.g. https://photos.example.org. Set TUNNEL_NETWORK to the connector's existing Docker network name. Keep the bot token and webhook secret blank for an API-only smoke test.
2. Run `docker compose up -d --build`. Configure a dedicated tunnel hostname routing all paths to `http://fridgenotes:38123`. Verify /healthz returns 200 and anonymous /api/v1/latest returns 401.
3. Stop any previous bot process. To migrate state, stop the container and copy a **consistent SQLite backup** to data/fridgenotes.db. Never transfer firmware dumps or local device passwords. Set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET (generate locally with `openssl rand -hex 32`). Run `docker compose up -d` again. The app registers the webhook automatically. Check `docker compose logs --tail 10 fridgenotes`. When switching back to polling, delete the Telegram webhook first.
4. For a managed installation with a promoted release, skip manual registration and use the [USB registration helper](diy.md#install-fridge-notes). Otherwise register each frame with a distinct ID on the server.

```sh
docker compose exec fridgenotes bun run frame add Kitchen
docker compose exec fridgenotes bun run frame list
```

With a native Bun deployment omit the docker compose exec fridgenotes prefix. The resulting data/scenes/Kitchen.json contains a private credential for that device. Transfer it and the matching `.backend` file if present securely to the provisioning computer. Follow [USB installation](diy.md#install-fridge-notes). See [signed updates](updates.md) to enable remote updates. To revoke access use `bun run frame revoke Kitchen` on the host running the database (with the same Compose prefix if applicable). This removes the registration and generated file. Re-register and reinstall the scene to rotate credentials. Previously cached pictures remain on the device.


## Privacy and transfers

The operator can access stored photos and metadata. Telegram also processes chat content. Pair only in trusted chats. Unpairing clears local files on the next successful sync. It leaves the chat gallery in place and does not securely erase flash.

Each new Telegram photo includes a snapshot of the sender’s first and last name when available, limited to 128 characters. Every frame in that chat gets the name in the gallery manifest and caches it by photo ID in `index.json`. It stays off the display. The name expires with the photo on the server and on the next successful gallery sync. Earlier photos can lack names. Telegram chat and message IDs for voice replies stay on the server. Treat cached devices and backups as private.

The scene requests microphone and asset write access. It writes a temporary WAV in its gallery folder and deletes it on cancellation or after the upload attempt. The service uses FFmpeg to convert it to Ogg Opus in memory and sends it with the frame name as a caption. Telegram retains sent messages. The frame gets a reply eligibility flag, never Telegram chat or message IDs. The server removes those IDs when the photo leaves the gallery.

## Legacy migration

For an upgrade from a shared gallery, back up SQLite and stop the old server first. Before starting the updated server, run `bun run frame adopt-legacy` **only** if all old devices and photos belong to the same chat. This requires exactly one recorded source chat and includes photos without source information. Otherwise leave old photos unassigned and pair frames individually. Upgrade the frame scene to 2.5.0 or later before transferring devices.

## Advanced setup on a trusted LAN

<details>
<summary>Manual scene upload for an existing standalone FrameOS installation</summary>

On a trusted local network, keep the frame awake and run the following with its hostname and admin login. curl prompts for the password. Read frameId from status and substitute it for ID. Use HTTPS if configured on the frame.

```sh
curl -fu admin http://sticky.local/status
curl -fu admin -H 'Content-Type: application/json' --data-binary @data/scenes/Kitchen.json 'http://sticky.local/api/frames/ID/scenes?activate=1'
```

Use fixed 270° portrait orientation (0° is 800 × 480 landscape) and leave Fridge Notes active. Configure the [FrameOS USB console](https://github.com/FrameOS/frameos/blob/main/embedded/esp32/README.md) with the following commands. Disable SD asset storage after choosing the Sticky preset so the cache uses internal flash even with an empty card slot. These are device settings, separate from the scene's 21600-second refresh interval.

```
set assets_sd 0
set auto_rotate 0
set rotate 270
set time_zone UTC
set wake_schedule 1
set wake_check 0
set deep_sleep_on_battery 0
set deep_sleep 1
```

Verify clock synchronization and the next wake time in device logs. FrameOS uses interval timing until its clock synchronizes. Tap the center third to request an extra refresh. Check a photo appears, repeat with Wi-Fi off, then restore Wi-Fi and confirm /frames catches up. Verify the next scheduled wake on battery. Leave the scene selected for scheduled delivery. Repeat with each device's own JSON.

Only outbound HTTPS from the frame is needed after setup. Never expose its local admin API to the internet.

</details>

## Website preview

Run `bun scripts/site.ts` from the project root and open `dist/public/index.html`. The static build includes public guides and sample screens. Only publish `dist/public/`. Never serve the repository root. The bot server also serves the same website at `/` and keeps the frame API authenticated. Restart the server after changing the pages. For Compose, rebuild with `docker compose up -d --build`.

Run `bun scripts/screens.ts` to refresh the demo images after display changes. The example QR points to a reserved invalid domain.
