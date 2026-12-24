# /// script
# requires-python = ">=3.10"
# dependencies = ["pyserial==3.5"]
# ///
"""Register one new FrameOS device on a remote Compose host and initialize via USB."""
import argparse
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import time

import serial

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("host", help="SSH host or alias")
parser.add_argument("directory", help="Directory on the host (relative to its home or absolute)")
parser.add_argument("name", help="New permanent device ID, distinct from the Telegram display name")
parser.add_argument("port", help="USB serial port of the new frame")
args = parser.parse_args()
if not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_-]{0,47}", args.name):
    parser.error("Choose an ID using letters, digits, underscores and hyphens")
os.umask(0o077)
os.chdir(Path(__file__).resolve().parents[1])
root = Path("data/scenes")
root.mkdir(parents=True, exist_ok=True)
scene = root / (args.name + ".json")
profile = scene.with_suffix(".backend")
if any(p.exists() for p in (scene, profile, scene.with_suffix(".admin"))):
    parser.error("This ID already has local files. For retries use setup-frame.py with the original scene.")

# Check the board before creating a registration or sending any secrets.
port = serial.Serial(None, 115200, timeout=0.25, write_timeout=5)
port.port = args.port
port.dtr = port.rts = False
with port:
    time.sleep(5)
    port.reset_input_buffer()
    port.write(b"\nstatus\n")
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        match = re.search(rb"frame_id:\s*(\d+)", port.readline())
        if match:
            if int(match[1]):
                parser.error("This device already has a FrameOS backend ID. Check the USB port.")
            break
    else:
        parser.error("No FrameOS status. Install FrameOS first and wake the device.")

# Only the new registration is exported. A duplicate on the server fails closed.
remote = (
    "cd " + shlex.quote(args.directory) +
    " && docker compose exec -T fridgenotes bun src/frame.ts add " + args.name +
    " </dev/null >&2 && docker compose exec -T fridgenotes bun -"
)
export = f"""
const base = "data/scenes/{args.name}";
const backend = await Bun.file(base + ".backend").json();
const scene = await Bun.file(base + ".json").json();
process.stdout.write(JSON.stringify({{backend,scene}}));
"""
result = subprocess.run(["ssh", "--", args.host, remote], input=export.encode(),
                        stdout=subprocess.PIPE, check=True)
bundle = json.loads(result.stdout)
for path, field in [(profile, "backend"), (scene, "scene")]:
    with path.open("x") as out:
        json.dump(bundle[field], out, ensure_ascii=False)
print("Private profile saved. To retry on the same frame, run", flush=True)
print(shlex.join(["uv", "run", "scripts/setup-frame.py", args.port, str(scene), "--initialize"]), flush=True)
subprocess.run([sys.executable, "scripts/setup-frame.py", args.port, str(scene), "--initialize"], check=True)
