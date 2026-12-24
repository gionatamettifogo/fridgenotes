# Fridge Notes

Each frame keeps the 36 newest photos in internal flash. The server assigns increasing IDs and serves them as `00001.png`, `00002.png`, etc. Numbers continue after eviction. Frames check at 00:00, 06:00, 12:00 and 18:00 UTC and on tap. A sleeping frame displays new arrivals on the next sync. It opens the newest image and caches the other arrivals. Large backlogs may need several short wakes.

Press UP or swipe right for an older photo. Press DOWN or swipe left for a newer one. Both use the local cache and stop at the ends. Long presses retain their FrameOS functions. The selection persists until a newer photo arrives. Edge gestures belong to FrameOS.

At 15% battery or lower, a large [Lucide plug-zap](https://lucide.dev/icons/plug-zap) symbol appears over the lower third of the screen. The frame checks its own battery on each render, including offline browsing. The warning clears on the first render above 15%. Sleeping frames keep their normal wake schedule.

## Voice replies and names

On a photo received after voice support was installed, press the AI button briefly to start recording. Press it again to send a voice reply to the original photo in the sender's private Telegram chat. Tap the screen to cancel. A long press remains reserved for FrameOS voice chat. At 60 seconds recording stops. Press AI within 30 seconds to send or the take is discarded. The frame keeps the selected photo fixed while recording. Older photos without a saved Telegram message cannot receive replies.

The scene requests microphone and asset write access. It writes a temporary WAV in its gallery folder and deletes it on cancellation or after the upload attempt. The service uses FFmpeg to convert it to Ogg Opus in memory and sends it with the frame name as a caption. Telegram retains sent messages. The frame gets a reply eligibility flag, never Telegram chat or message IDs. The server removes those IDs when the photo leaves the gallery.

Use `/frames` to see current names and delivery. Send `/rename Kitchen Family room`, then `/rename "Family room" Lounge`. Names must be unique. Server operators can still use the stable ID with `bun run frame rename Kitchen "Family room"`. No credential or firmware changes are needed. Anyone allowed to publish can rename any frame. With the default open access, anyone messaging the bot can publish photos and receive replies to their own photos.

## Development

Use Bun 1.4.4 or compatible and FFmpeg with libopus (included in the Docker image). Run `bun install --frozen-lockfile`. On a fresh checkout copy .env.example to .env and keep it private. Set TELEGRAM_BOT_TOKEN, then run `bun run start`. Only one process should poll the bot. Without a token the HTTP service still runs.

**An empty TELEGRAM_ALLOWED_USER_IDS allows anyone in a private chat to publish photos and see frame status.** To restrict access, send /whoami and enter comma-separated numeric IDs in that setting. Local edits take effect on the next message. Restart after changing the token. Docker Compose reads environment variables at container creation, so repeat `docker compose up -d` after editing .env.

Send a photo or JPEG/PNG document up to 10 MiB and 32 megapixels. /frames shows last check-in, battery when reported and whether the frame decoded the latest image. “Latest photo received” means the scene decoded the image. It cannot confirm the physical panel refresh. The bot replies to the original message with the processed photo and publication caption. Telegram may recompress that preview. The server auto-orients, flattens transparency on white, center-crops to fill 480 × 800 without stretching and applies serpentine Stucki error diffusion for the monochrome FrameOS driver. The frame gets the lossless PNG.

Run `bun run check` and `bun test` (requires curl). Tests simulate Telegram and frame APIs without contacting Telegram or changing your database.

## Network topology

```mermaid
flowchart LR
  Telegram -->|POST /telegram/webhook| Edge[HTTPS hostname]
  Frames[Independent Wi-Fi frames] -->|GET latest and photo, POST ack| Edge
  Edge -->|Cloudflare Tunnel| Connector[Outbound connector]
  Connector -->|Private Docker network| App[Fridge Notes on port 38123]
  App --> DB[(SQLite volume)]
  App -->|Download photos and send replies| Telegram
```

A single application instance handles both protocols. The tunnel connector and application share an external Docker network. No host port is published. Frames on different networks need only outbound HTTPS. The server never connects to a frame. Avoid cache rules, interactive login and browser challenges on these machine endpoints.

| Route | Authorization | Purpose |
| --- | --- | --- |
| GET /healthz | Public | Basic process liveness |
| POST /telegram/webhook | Telegram secret header | Private-chat messages, serialized with duplicate suppression |
| GET /api/v1/latest | Device bearer credential | Record check-in and return the newest-first gallery |
| GET /api/v1/photos/{version} | Device bearer credential | Download a base64 PNG as JSON |
| POST /api/v1/photos/{version}/voice | Device bearer credential | Send a WAV voice reply for the selected photo |
| POST /api/v1/ack | Device bearer credential | Record decoded version |

## Always-on deployment

1. On the host, create a private .env from .env.example. Set PUBLIC_BASE_URL to an HTTPS origin without a trailing slash, e.g. https://photos.example.org. Set TUNNEL_NETWORK to the connector's existing Docker network name. Keep the bot token and webhook secret blank for an API-only smoke test.
2. Run `docker compose up -d --build`. Configure a dedicated tunnel hostname routing all paths to `http://fridgenotes:38123`. Verify /healthz returns 200 and anonymous /api/v1/latest returns 401.
3. Stop any previous bot process. To migrate state, stop the container and copy a **consistent SQLite backup** to data/fridgenotes.db. Never transfer firmware dumps or local device passwords. Set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET (generate locally with `openssl rand -hex 32`). Run `docker compose up -d` again. The app registers the webhook automatically. Check `docker compose logs --tail 10 fridgenotes`. When switching back to polling, delete the Telegram webhook first.
4. Register each frame with a distinct name on the server.

```sh
docker compose exec fridgenotes bun run frame add Kitchen
docker compose exec fridgenotes bun run frame list
```

With a native Bun deployment omit the docker compose exec fridgenotes prefix. The resulting data/scenes/Kitchen.json contains a private credential for that device. Transfer it securely to your provisioning computer. To revoke access use `bun run frame revoke Kitchen` on the host running the database (with the same Compose prefix if applicable). This removes the registration and generated file. Re-register and reinstall the scene to rotate credentials. Previously cached pictures remain on the device.

## Sticky setup

1. Back up any wanted device data. [Standalone FrameOS](https://flash.frameos.net/) replaces Seeed firmware. Select Seeed reTerminal Sticky, enter Wi-Fi and set a unique admin password. Use a release supporting [JS asset access and saveBase64Field](https://frameos.net/guide/apps/). [Seeed recovery](https://www.seeedstudio.com/sticky/playground/firmware/) reinstalls factory firmware.
2. On a trusted local network, keep the frame awake and run the following with its hostname and admin login. curl prompts for the password. Read frameId from status and substitute it for ID. Use HTTPS if configured on the frame.

```sh
curl -fu admin http://sticky.local/status
curl -fu admin -H 'Content-Type: application/json' --data-binary @data/scenes/Kitchen.json 'http://sticky.local/api/frames/ID/scenes?activate=1'
```

3. Use fixed 270° portrait orientation (0° is 800 × 480 landscape) and leave Fridge Notes active. Configure the [FrameOS USB console](https://github.com/FrameOS/frameos/blob/main/embedded/esp32/README.md) with the following commands. Disable SD asset storage after choosing the Sticky preset so the cache uses internal flash even with an empty card slot. These are device settings, separate from the scene's 21600-second refresh interval.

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

4. Verify clock synchronization and the next wake time in device logs. FrameOS uses interval timing until its clock synchronizes. Tap to request an extra refresh. Check a photo appears, repeat with Wi-Fi off, then restore Wi-Fi and confirm /frames catches up. Verify the next scheduled wake on battery. Leave the scene selected for scheduled delivery. Repeat with each device's own JSON.

Only outbound HTTPS from the frame is needed after setup. Never expose its local admin API to the internet.

### USB setup and changing Wi-Fi

For a fresh, **already flashed** FrameOS Sticky, the USB alternative to the HTTP upload and power settings above is

```sh
uv run scripts/setup-frame.py /dev/cu.usbmodemXXXX data/scenes/Kitchen.json --initialize
```

This configures the Sticky preset, creates an admin password beside the private scene in Kitchen.admin, activates Fridge Notes and enables deep sleep. Omit --initialize for scene updates. Wake the device first if needed.

On first use, swipe down from the top of the display to choose the 2.4 GHz network and type its password. A tap while disconnected requests that settings page. A failed scheduled connection keeps the existing photo on screen.

For a trusted LAN test only, use `bun run frame add Kitchen --lan http://192.168.1.100:3000` with the host's current private IPv4 address. This transmits the credential and image without TLS. Revoke this test registration and generate a fresh HTTPS scene when moving the frame off-site. Keep any firmware backups and admin passwords on the provisioning Mac, outside the server deployment.
