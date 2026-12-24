# Install Fridge Notes on a Sticky

If the display already says **Fridge Notes**, [pair it in Telegram](../README.md#pair-your-frame). Pairing another chat never requires flashing.

## Before you start

Use one [Seeed Studio reTerminal Sticky](https://www.seeedstudio.com/reTerminal-Sticky-p-6861.html) (ESP32-S3, 32 MB), a USB data cable, a computer with [uv](https://docs.astral.sh/uv/getting-started/installation/) and this repository. Run commands from its root.

Choose a service **before erasing anything**.

- **Hosted** — Request one private setup file (`Kitchen.json` in this example) per frame from the operator. Save it in `data/scenes/` along with the matching `Kitchen.backend` if provided. No bot token or server login required. Hosted registration is currently manual.
- **Self-hosted** — [Set up a bot and server](server.md). Register one unique ID per device and copy its files securely. If using the managed SSH shortcut below, skip manual registration.

## Flash FrameOS once

**Flashing replaces the factory firmware and can erase all settings and data.** Back up anything you want to keep first. [Seeed’s recovery tool](https://www.seeedstudio.com/sticky/playground/firmware/) can reinstall factory software. It cannot restore your settings.

1. Connect the Sticky. Allow the USB accessory if prompted. Close serial monitors.
2. Open the [FrameOS flasher](https://flash.frameos.net/) in desktop Chrome or Edge. Choose **Set up a standalone frame**, select **Seeed reTerminal Sticky** and follow the prompts. Check the board and USB port before writing. Stop if the board is missing or the chip or capacity differs.
3. Wait until flashing completes. Close the flasher to free the port. If the device already runs compatible FrameOS, skip this entire step.

<details>
<summary>Terminal alternative and optional full backup (macOS or Linux)</summary>

Find the port with `ls /dev/cu.usbmodem*` on macOS or `ls /dev/ttyACM*` on Linux. Replace the sample path. Verify the chip and **32 MB** before reading or writing.

```sh
PORT=/dev/cu.usbmodemXXXX
sticky_tool() {
  uv run --no-project --with esptool==5.7.0 esptool --chip esp32s3 --port "$PORT" --baud 230400 "$@"
}
sticky_tool flash-id
```

For a backup, use a unique filename for each device. Keep it private.

```sh
umask 077
mkdir -p private-device
sticky_tool read-flash 0x0 0x2000000 private-device/Kitchen-factory.bin
```

For the tested build, download the **combined** `frameos-2026.12.8-esp32-s3-32mb.bin` and its `.minisig` from [FrameOS releases](https://github.com/FrameOS/frameos/releases/tag/v2026.12.8) into `private-device/`. Save the [firmware signing key](https://github.com/FrameOS/frameos/blob/main/release-assets/firmware-signing.pub) there as `firmware-signing.pub`. Verify with [Minisign](https://jedisct1.github.io/minisign/). Never write an OTA or app-only image at offset zero.

```sh
IMAGE=private-device/frameos-2026.12.8-esp32-s3-32mb.bin
minisign -Vm "$IMAGE" -p private-device/firmware-signing.pub
```

Only after successful verification and when ready to erase the selected device, run the following. Wait for hash verification and reset.

```sh
sticky_tool write-flash --erase-all 0x0 "$IMAGE"
```

</details>

## Install Fridge Notes

Find the port again after reboot. Use **one** of these methods.

**With your private files** — Check that the files belong to this frame. For a fresh install, run

```sh
uv run scripts/setup-frame.py /dev/cu.usbmodemXXXX data/scenes/Kitchen.json --initialize
```

**Managed server shortcut** — Operators with SSH access to a Compose server and a [promoted release](updates.md) can register, fetch credentials and initialize a new device in one step. Replace the host, project directory relative to the SSH home, unused ID and port.

```sh
uv run scripts/register-frame.py HOST github/fridgenotes Kitchen /dev/cu.usbmodemXXXX
```

Keep USB connected until the scene is accepted and setup finishes. Initialization sets portrait rotation, internal storage, wake schedule and a unique password in `Kitchen.admin`. Keep the files private. For a retry, use the same files and ID. Never clone a configured device.

[Connect Wi-Fi and pair →](../README.md#pair-your-frame)

If the screen stays unchanged, wake it, swipe down to check Wi-Fi and tap the center. Check `/frames` in the chosen chat. A successful decode confirms receipt, not the physical refresh. A failed scheduled connection leaves the previous photo visible.
