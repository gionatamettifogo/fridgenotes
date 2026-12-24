# Fridge Notes

Each frame keeps the 36 newest photos in internal flash. The server assigns increasing photo numbers within each chat and serves them as `00001.png`, `00002.png`, etc. Numbers continue after eviction. Frames check at 00:00, 06:00, 12:00 and 18:00 UTC and on a center tap. A sleeping frame displays new arrivals on the next sync. It opens the newest image and caches the other arrivals. Large backlogs may need several short wakes.

Tap the left third, press UP or swipe right for an older photo. Tap the right third, press DOWN or swipe left for a newer one. Both use the local cache and stop at the ends. Long presses retain their FrameOS functions. The selection persists until a newer photo arrives. Edge gestures belong to FrameOS.

At 15% battery or lower, a white [Lucide battery](https://lucide.dev/icons/battery) with a black outline appears in the center of the lower third. The battery temporarily hides the heart on liked photos. The like stays saved. The frame checks its own battery on each render, including offline browsing. The warning clears on the first render above 15%. Sleeping frames keep their normal wake schedule.

Each new Telegram photo includes a snapshot of the sender’s first and last name when available, limited to 128 characters. Every frame in that chat gets the name in the gallery manifest and caches it by photo ID in `index.json`. It stays off the display. The name expires with the photo on the server and on the next successful gallery sync. Earlier photos can lack names. Telegram chat and message IDs for voice replies stay on the server. Treat cached devices and backups as private.

Tap the bottom center (middle third, bottom 20%) to add a heart reaction to the original Telegram message for the displayed photo. All frames share the bot’s reaction. After Telegram confirms the like, a white [Lucide heart](https://lucide.dev/icons/heart) appears on the photo. Each frame remembers its own likes until the photo expires. Repeated taps keep the same heart. Tap higher in the middle to refresh. During recording any tap cancels.

## Private and group galleries

Each Telegram private chat, group or supergroup has an independent 36-photo gallery. A frame belongs to one chat at a time. Each new gallery starts at #1. Captions, /frames, cached filenames and replies use the same chat-specific numbers. Pairing or removing a frame does not reset them. Existing galleries keep their earlier numbers and continue from their highest number. Database IDs remain globally unique and internal. No inbound connection to a frame is required.

1. For a group, add the bot and allow it to send text, photos, voice messages and heart reactions. To receive ordinary group photos, disable group privacy for this bot using /setprivacy in BotFather. Re-add the bot if necessary. With privacy enabled, reply to the bot’s /help response with a photo. [Telegram group privacy](https://core.telegram.org/bots/features#privacy-mode)
2. Connect an unpaired frame to Wi-Fi. Scan its QR code with your phone and tap **Start** in Telegram. Select **My private chat** to confirm there, or **A Telegram group** and then **Choose group**. If the bot is missing, use **Add bot to group** and select that same group. Only the person who scanned can confirm that request in the chosen chat. Reply to the naming prompt, or rename later. Create a new group in Telegram first if needed.
3. Each QR link and its six-digit alternative share a single 30-minute ticket. Keep the screen private until connected. While pairing, the app requests another check after ten seconds. After expiration, tap for a new code. To pair manually, send `/pair 123456 Living room` in the desired chat with the displayed code and an optional name. Five failed guesses per account or 60 across the service in 15 minutes pause numeric pairing. Each successful pairing invalidates all pending requests for that frame. Repeat for each device. Photos are accepted when at least one frame is paired. The bot ignores ordinary group conversation. All allowed members can publish, rename, pair and disconnect frames in that chat.
4. To transfer a frame, send `/unpair Living room` in the old chat. That immediately cuts off server access to that gallery. An offline frame can still display cached photos. Tap it online and **wait for the pairing screen** before handing it over. The app removes cached photos, sender names, likes and the recording file before requesting a fresh code. This is file deletion, not a secure flash erase. Removing the bot from a group disconnects its frames when Telegram delivers the membership change. Gallery history stays with the chat.

For an upgrade from a shared gallery, back up SQLite and stop the old server first. Before starting the updated server, run `bun run frame adopt-legacy` **only** if all old devices and photos belong to the same chat. This requires exactly one recorded source chat and includes photos without source information. Otherwise leave old photos unassigned and pair frames individually. Upgrade the frame scene to 2.5.0 or later before transferring devices.

## Voice replies and names

On a photo received after voice support was installed, press the AI button briefly to start recording. Press it again to send a voice reply to the original photo in the originating Telegram chat. Tap the screen to cancel. A long press remains reserved for FrameOS voice chat. At 60 seconds recording stops. Press AI within 30 seconds to send or the take is discarded. The frame keeps the selected photo fixed while recording. Older photos without a saved Telegram message cannot receive replies.

The scene requests microphone and asset write access. It writes a temporary WAV in its gallery folder and deletes it on cancellation or after the upload attempt. The service uses FFmpeg to convert it to Ogg Opus in memory and sends it with the frame name as a caption. Telegram retains sent messages. The frame gets a reply eligibility flag, never Telegram chat or message IDs. The server removes those IDs when the photo leaves the gallery.

Use `/frames` to see current names and delivery. Send `/rename Kitchen Family room`, then `/rename "Family room" Lounge`. Names must be unique within the chat. Server operators can still use the stable ID with `bun run frame rename Kitchen "Family room"`. No credential or firmware changes are needed. Only frames paired to the current chat appear in Telegram.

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
| POST /telegram/webhook | Telegram secret header | Private and group messages and membership changes, serialized with duplicate suppression |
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
4. For a managed installation with a promoted release, skip manual registration and use the [USB registration helper](#register-an-additional-frame-over-usb). Otherwise register each frame with a distinct ID on the server.

```sh
docker compose exec fridgenotes bun run frame add Kitchen
docker compose exec fridgenotes bun run frame list
```

With a native Bun deployment omit the docker compose exec fridgenotes prefix. The resulting data/scenes/Kitchen.json contains a private credential for that device. Transfer it securely to your provisioning computer. To revoke access use `bun run frame revoke Kitchen` on the host running the database (with the same Compose prefix if applicable). This removes the registration and generated file. Re-register and reinstall the scene to rotate credentials. Previously cached pictures remain on the device.

## Register an additional frame over USB

Use this shortcut with a running Compose server and a promoted signed release. It registers **one new, already flashed** FrameOS Sticky, retrieves its private credentials over SSH and installs the scene in one command. Never copy a different frame’s files. No Telegram token belongs on a frame.

1. Connect the new frame with a USB data cable. On macOS, allow the new accessory when prompted. If it runs factory firmware, first back up anything you want to keep and install [FrameOS](https://flash.frameos.net/) for the Seeed reTerminal Sticky (ESP32-S3, 32 MB). Flashing replaces the factory system. Close the flasher and any serial monitor.
2. On the Mac, run `ls /dev/cu.usbmodem*` to find the connected port. In the repository, substitute the SSH host, remote project path relative to the SSH home directory, unused device ID and exact USB port below.

```sh
uv run scripts/register-frame.py HOST github/fridgenotes Frame2 /dev/cu.usbmodemXXXX
```

3. Keep USB connected until the scene is accepted and deep sleep is enabled. The private scene, backend profile and admin password are stored in the ignored `data/scenes` directory. If setup is interrupted after the files arrive, use the printed retry command on that same frame.
4. Swipe down to choose a 2.4 GHz Wi-Fi network. Tap the center once connected. Scan the QR code, confirm the destination and check `/frames` in that chat.
5. For the next device repeat with its own USB port and a fresh ID such as `Frame3`. Use the same chat for a shared gallery or a different chat for separate photos.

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

4. Verify clock synchronization and the next wake time in device logs. FrameOS uses interval timing until its clock synchronizes. Tap the center third to request an extra refresh. Check a photo appears, repeat with Wi-Fi off, then restore Wi-Fi and confirm /frames catches up. Verify the next scheduled wake on battery. Leave the scene selected for scheduled delivery. Repeat with each device's own JSON.

Only outbound HTTPS from the frame is needed after setup. Never expose its local admin API to the internet.

### USB setup and changing Wi-Fi

For a fresh, **already flashed** FrameOS Sticky, the USB alternative to the HTTP upload and power settings above is

```sh
uv run scripts/setup-frame.py /dev/cu.usbmodemXXXX data/scenes/Kitchen.json --initialize
```

This configures the Sticky preset, creates an admin password beside the private scene in Kitchen.admin, activates Fridge Notes and enables deep sleep. For managed frames, copy both private files before initialization and use [remote app updates](#remote-app-updates) thereafter. Omit both flags for a manual scene upload. Wake the device first if needed.

On first use, swipe down from the top of the display to choose the 2.4 GHz network and type its password. A center tap while disconnected requests that settings page. A failed scheduled connection keeps the existing photo on screen.

For a trusted LAN test only, use `bun run frame add Kitchen --lan http://192.168.1.100:3000` with the host's current private IPv4 address. This transmits the credential and image without TLS. Revoke this test registration and generate a fresh HTTPS scene when moving the frame off-site. Keep any firmware backups and admin passwords on the provisioning Mac, outside the server deployment.

## Remote app updates

Use a dedicated Sticky running FrameOS with embedded backend support (tested on 2026.12.8). FrameOS pulls a complete set containing the single `notes` scene over outbound HTTPS. This can replace other installed scenes. The application keeps its existing assets directory, Wi-Fi, display name and photo credentials. FrameOS firmware upgrades are separate. A disconnected frame keeps its local gallery and checks again when online.

### Signing and first enrollment

Run these commands once on the trusted development machine. Keep an encrypted backup of `private-device/release.key` off the server. Only send the public key and signed artifact to the deployment host using a trusted channel. Replace HOST and the example release number as needed.

```sh
bun src/release.ts init
bun src/release.ts sign
ssh HOST 'cd fridgenotes && docker compose exec -T fridgenotes sh -c "set -C; cat >data/release.pub"' <private-device/release.pub
ssh HOST 'cd fridgenotes && docker compose exec -T fridgenotes bun src/release.ts import' <private-device/2.4.1.json
```

The service verifies Ed25519 signatures on the version and app source at import and before generating each download. The server supplies device settings, wrapper and private credentials. FrameOS trusts HTTPS and does not check the signature on the device. Protect the server, its public key pin and the TLS endpoint. Keep `data/`, `private-device/`, and all provisioning files out of source control. The backend key may also grant local device access. Back up the private scene files with the database because the service needs them to regenerate downloads.

On the deployment host, use a registered ID for the first test frame. These commands require shell access and are unavailable from Telegram.

```sh
docker compose exec fridgenotes bun src/release.ts enroll Kitchen 2.4.1
docker compose exec fridgenotes bun src/release.ts status
```

Securely copy both `data/scenes/Kitchen.json` and `data/scenes/Kitchen.backend` to the provisioning computer under the same private directory. Use the existing frame’s own files. For an existing installation, run the following once to set backend access and restart without reinitializing Wi-Fi or changing the admin password.

```sh
uv run scripts/setup-frame.py /dev/cu.usbmodemXXXX data/scenes/Kitchen.json --enroll
```

For a fresh frame, use `--initialize` instead. After the first confirmation, promote the version. Subsequent HTTPS registrations with `bun run frame add ID` generate both files automatically using the promoted version. Use a unique ID and credentials for every frame. Verify each with `status` and Telegram’s /frames.

### Rolling out changes

For a new app release, bump the version in src/scene.ts, run `bun run check` and `bun test`, sign and import as above. Each version is immutable. Deploy any required server changes first. Stage on one frame and check the result before promotion.

```sh
docker compose exec fridgenotes bun src/release.ts stage Kitchen 2.4.1
docker compose exec fridgenotes bun src/release.ts status
docker compose exec fridgenotes bun src/release.ts promote 2.4.1
```

Promotion requires a confirmed installation. It assigns the build to enrolled devices and sets the default for new ones. Each device checks on its own wake cycle. Conditional requests avoid repeated scene downloads. The app confirms after a successful gallery sync and image decode when photos exist. This cannot verify physical panel refresh. A pending update falls back to the last confirmed configuration after three unconfirmed attempts, evaluated at the next online command check. Checks less than five minutes apart count together. Recovery requires a previous confirmation and working FrameOS networking. A first installation or firmware failure may require USB.

To change one device, supply interval in seconds (1, 2, 3, 4, 6, 8, 12 or 24 hours), portrait rotation (90 or 270) and low battery percentage (0–100). The defaults below match the six-hour UTC schedule used for Telegram estimates. Rollback restores the prior confirmed build and settings for one device.

```sh
docker compose exec fridgenotes bun src/release.ts config Kitchen 21600 270 15
docker compose exec fridgenotes bun src/release.ts rollback Kitchen
```
