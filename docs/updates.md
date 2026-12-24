# Remote app updates

Use a dedicated Sticky running FrameOS with embedded backend support (tested on 2026.12.8). FrameOS downloads the `notes` scene over outbound HTTPS. Subsequent updates can patch the installed scene. This can replace other installed scenes. The application keeps its existing assets directory, Wi-Fi, display name and photo credentials. FrameOS firmware upgrades are separate. A disconnected frame keeps its local gallery and checks again when online.

### Signing and first enrollment

Run these commands once on the trusted development machine. Keep an encrypted backup of `private-device/release.key` off the server. Only send the public key and signed artifact to the deployment host using a trusted channel. Replace HOST and the example release number as needed.

```sh
bun src/release.ts init
bun src/release.ts sign
ssh HOST 'cd fridgenotes && docker compose exec -T fridgenotes sh -c "set -C; cat >data/release.pub"' <private-device/release.pub
ssh HOST 'cd fridgenotes && docker compose exec -T fridgenotes bun src/release.ts import' <private-device/2.6.0.json
```

The service verifies Ed25519 signatures on the version and app source at import and before generating each download. The server supplies device settings, wrapper and private credentials. FrameOS trusts HTTPS and does not check the signature on the device. Protect the server, its public key pin and the TLS endpoint. Keep `data/`, `private-device/`, and all provisioning files out of source control. The backend key may also grant local device access. Back up the private scene files with the database because the service needs them to regenerate downloads.

On the deployment host, use a registered ID for the first test frame. These commands require shell access and are unavailable from Telegram.

```sh
docker compose exec fridgenotes bun src/release.ts enroll Kitchen 2.6.0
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
docker compose exec fridgenotes bun src/release.ts stage Kitchen 2.6.0
docker compose exec fridgenotes bun src/release.ts status
docker compose exec fridgenotes bun src/release.ts promote 2.6.0
```

Promotion requires a confirmed installation. It assigns the build to enrolled devices and sets the default for new ones. Each device checks on its own wake cycle. Conditional requests avoid repeated scene downloads. The app confirms after a successful gallery sync and image decode when photos exist. This cannot verify physical panel refresh. A pending update falls back to the last confirmed configuration after three unconfirmed attempts, evaluated at the next online command check. Checks less than five minutes apart count together. Recovery requires a previous confirmation and working FrameOS networking. A first installation or firmware failure may require USB.

To change one device, supply interval in seconds (1, 2, 3, 4, 6, 8, 12 or 24 hours), portrait rotation (90 or 270) and low battery percentage (0–100). The defaults below match the six-hour UTC schedule used for Telegram estimates. Rollback restores the prior confirmed build and settings for one device.

```sh
docker compose exec fridgenotes bun src/release.ts config Kitchen 21600 270 15
docker compose exec fridgenotes bun src/release.ts rollback Kitchen
```
