#!/bin/bash
# One-time installer for Google Chrome on macOS. Run with the Holodex Plus extension ID.
set -euo pipefail
umask 077
[[ $(uname -s) == Darwin && ${1:-} =~ ^[a-p]{32}$ ]] || {
  echo '請在 macOS 使用 Holodex Plus 設定頁提供的完整安裝指令。' >&2
  exit 1
}
command -v uv >/dev/null || { echo '請先安裝 uv（https://docs.astral.sh/uv/）' >&2; exit 1; }

base="$HOME/Library/Application Support/Holodex-Plus/LiveCaption"
mkdir -p "$base"
cd "$base"
source_url=https://raw.githubusercontent.com/begin0808/LiveCaption/ab3dc63c4b907fcba44aef6a12e28c5230d54ae0/backend
for file in main.py requirements.txt download_models.py; do
  curl -fsSL --retry 2 "$source_url/$file" -o "$file.tmp"
  mv "$file.tmp" "$file"
done
if [[ ! -x .venv/bin/python ]]; then uv venv --python 3.12; fi
uv pip install --python .venv/bin/python -r requirements.txt
.venv/bin/python download_models.py

cat > launch <<'SH'
#!/bin/sh
cd "$(dirname "$0")" || exit 1
exec .venv/bin/python -I host.py "$@"
SH
chmod 700 launch

cat > host.py <<'PY'
import asyncio
import json
import os
import socket
import struct
import sys

# Reserve stdout for Chrome's length-prefixed messages. Keep transcripts out of browser logs.
output = os.dup(1)
with open(os.devnull, "w") as sink:
    os.dup2(sink.fileno(), 1)
sys.path.insert(0, os.path.dirname(__file__))
import main
import uvicorn

origin = sys.argv[1].rstrip("/").encode()

async def app(scope, receive, send):
    if scope["type"] == "websocket" and dict(scope["headers"]).get(b"origin") != origin:
        await send({"type": "websocket.close", "code": 1008})
        return
    await main.app(scope, receive, send)

class Server(uvicorn.Server):
    async def startup(self, sockets=None):
        await super().startup(sockets)
        if self.started:
            # Chrome closes stdin when the last player disconnects.
            loop = asyncio.get_running_loop()
            def disconnected():
                loop.remove_reader(0)
                self.should_exit = True
            loop.add_reader(0, disconnected)
            data = json.dumps({"port": listener.getsockname()[1]}).encode()
            os.write(output, struct.pack("=I", len(data)) + data)

with socket.create_server(("127.0.0.1", 0)) as listener:
    Server(uvicorn.Config(app, log_level="warning")).run(sockets=[listener])
PY

.venv/bin/python -I - "$1" <<'PY'
import json
import sys
from pathlib import Path

hosts = Path.home() / "Library/Application Support/Google/Chrome/NativeMessagingHosts"
hosts.mkdir(parents=True, exist_ok=True)
name = "net.holodex_plus.livecaption"
path = hosts / (name + ".json")
origins = set(json.loads(path.read_text())["allowed_origins"]) if path.exists() else set()
origins.add("chrome-extension://" + sys.argv[1] + "/")
manifest = dict(name=name, description="Holodex Plus LiveCaption", type="stdio",
                path=str(Path.cwd() / "launch"), allowed_origins=sorted(origins))
temp = path.with_suffix(".tmp")
temp.write_text(json.dumps(manifest, indent=2))
temp.replace(path)
PY
echo 'LiveCaption 安裝完成。回到影片，按播放器翻譯鍵即可啟動。'
