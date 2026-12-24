# /// script
# requires-python = ">=3.10"
# dependencies = ["pyserial==3.5"]
# ///
"""Provision an already flashed FrameOS Sticky over its USB serial console."""
import argparse
import json
import os
import re
from pathlib import Path
import secrets
import time

import serial

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("port")
parser.add_argument("scene", type=Path)
mode = parser.add_mutually_exclusive_group()
mode.add_argument("--enroll", action="store_true", help="Enable backend pulls only on an existing frame")
mode.add_argument("--initialize", action="store_true", help="Configure a fresh Sticky and set an admin password")
args = parser.parse_args()
scene = args.scene.read_bytes()
if json.loads(scene)["id"] != "notes":
    raise ValueError("Expected a Fridge Notes scene")
backend_path = args.scene.with_suffix(".backend")
backend = None
if args.enroll or (args.initialize and backend_path.exists()):
    backend = json.loads(backend_path.read_text())
    if not (re.fullmatch(r"https://[a-z0-9.-]+(:[0-9]+)?", backend["origin"])
            and re.fullmatch(r"[a-f0-9]{64}", backend["apiKey"])
            and type(backend["id"]) is int and 0 < backend["id"] < 2**31
            and json.loads(scene)["apps"]["photo"]["sources"]["app.ts"].startswith(
                'const origin = "' + backend["origin"] + '",')):
        raise ValueError("Invalid backend profile")
password_file = args.scene.with_suffix(".admin")
port = serial.Serial(port=None, baudrate=115200, timeout=0.25, write_timeout=15)
port.port = args.port
port.dtr = port.rts = False


def send(text):
    port.write((text + "\n").encode())
    port.flush()


def wait_for(marker, seconds=15):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        line = port.readline()
        if b"__FRAMEOS_USB_ERROR__" in line or b"error:" in line.lower() and marker.startswith(b"ok:"):
            raise RuntimeError(f"Device rejected {marker!r}")
        if marker in line:
            return
    raise TimeoutError(f"No {marker!r} from FrameOS")


def setting(name, value):
    send(f"set {name} {value}")
    wait_for(f"ok: {name} set".encode())
    print("Configured", name, flush=True)


with port:
    # The USB serial bridge may reset the board when the port opens.
    time.sleep(5)
    port.reset_input_buffer()
    send("")
    send("status")
    wait_for(b"hardware:")
    if args.initialize:
        if not password_file.exists():
            with os.fdopen(os.open(password_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as out:
                out.write(secrets.token_hex(16))
        setting("hardware", "seeed_reterminal_sticky")
        # The Sticky preset points scene assets at the microSD slot even when empty.
        setting("assets_sd", "0")
        setting("auto_rotate", "0")
        setting("rotate", "270")
        setting("admin_user", "admin")
        setting("admin_pass", password_file.read_text().strip())
        setting("admin_auth", "1")
        setting("frame_settings_on_screen", "1")
        setting("render_mode", "local")
        setting("time_zone", "UTC")
        setting("wake_schedule", "1")
        setting("wake_check", "0")
        setting("deep_sleep_on_battery", "0")
        setting("deep_sleep", "0")
        send("restart")
        time.sleep(6)
        send("status")
        wait_for(b"seeed_reterminal_sticky", 25)
    if backend:
        setting("server_send_logs", "0")
        setting("frame_id", str(backend["id"]))
        setting("api_key", backend["apiKey"])
        setting("backend", backend["origin"])
    if args.enroll:
        send("restart")
        raise SystemExit(0)
    send(f"usb_api scene-put {len(scene)} activate")
    wait_for(b"__FRAMEOS_USB_READY__ scene-put")
    for pos in range(0, len(scene), 256):
        port.write(scene[pos:pos + 256])
        port.flush()
    wait_for(b"__FRAMEOS_USB_OK__ scene-put", 30)
    print("FrameOS accepted the Fridge Notes scene")
    if args.initialize:
        setting("deep_sleep", "1")
        send("restart")
