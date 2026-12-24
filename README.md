# Fridge Notes

Fridge Notes helps families stay in touch through photos on their fridges. Send a picture to a Telegram group and it appears on the little e-paper frames in everyone’s kitchens. A grandparent can tap a heart or record a voice reply right from the frame.

Make your own private network of frames across homes and countries. Pair several frames to one family group, or use a private chat for a single household. Each chat has a separate gallery, and each frame keeps the latest 36 photos to browse offline.

**Already set up?** [Pair your frame](#pair-your-frame). **New hardware?** [Install it yourself](docs/diy.md) on a [Seeed Studio reTerminal Sticky](https://www.seeedstudio.com/reTerminal-Sticky-p-6861.html).

Use the free hosted service with a setup file from the operator, or [run your own service](docs/server.md) with your own Telegram bot. To get help from Claude or Codex, open this repository and ask it to **“Read AGENTS.md and guide me through setting up one frame.”**

## Pair your frame

| 1 · Connect | 2 · Pair | 3 · Send |
| :---: | :---: | :---: |
| <img src="site/wifi.png" alt="Connect to Wi-Fi screen" width="210"> | <img src="site/pair.png" alt="Example pairing screen with a dummy QR code" width="210"> | <img src="site/ready.png" alt="Waiting for a photo screen" width="210"> |

1. Swipe down on the frame, choose **2.4 GHz Wi-Fi** and enter the password. Tap the center.
2. Scan **your frame’s QR** and tap **Start** in Telegram. Choose **My private chat** or **A Telegram group → Choose group**. Create the group first and add the bot if prompted. Tap **Connect frame** in the destination chat and reply with a name.
3. Send a photo there. The bot replies with a monochrome preview. Tap the center to fetch it now, or wait for the next check at 00:00, 06:00, 12:00 or 18:00 UTC.

The screens above use demo data. The real QR and its alternative, `/pair 123456 Kitchen` with your own code, expire together after 30 minutes. Tap for a fresh code. Keep it private.

Repeat for each frame. Pair to the same chat to share photos. Each chat keeps its own last 36 photos, numbered from #1. The newest opens first. Everyone allowed in that chat can publish and manage frames.

## Use the frame

| Action | How |
| --- | --- |
| Older / newer | Tap left / right, swipe right / left or press up / down. Works offline. |
| Like | Tap bottom center. The bot adds a heart to the original photo. A low battery warning takes priority at 15% or less. |
| Voice reply | Briefly press AI to record, then again to send with the frame’s name. Tap to cancel. After 60 seconds you have 30 seconds to send. |
| Check delivery | Send `/frames` in the paired chat. |
| Rename | Send `/rename "Living room" Kitchen`. |
| Disconnect | Send `/unpair Kitchen`. Tap the frame online and **wait for the pairing screen** before handing it over. Offline frames keep cached photos. |

[Website preview](site/index.html) · [DIY installation](docs/diy.md) · [Server and privacy](docs/server.md) · [Remote updates](docs/updates.md) · [Agent guide](AGENTS.md) · [MIT license](LICENSE)

The [Seeed Studio logo](https://github.com/Seeed-Studio.png) belongs to Seeed Studio and is excluded from the project license. This is an independent project. The display uses [Lucide icons](https://lucide.dev/license).
