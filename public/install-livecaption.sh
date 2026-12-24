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
if [[ $(uname -m) == arm64 ]]; then
  uv pip install --python .venv/bin/python --only-binary=:all: 'pywhispercpp==1.5.1' ||     echo 'Whisper 元件安裝失敗，SenseVoice 仍可使用。Whisper 會顯示不可用。' >&2
  if .venv/bin/python - <<'PY'
import subprocess
from pathlib import Path
marked = False
for path in Path(".venv").rglob("*"):
    if not path.is_file():
        continue
    text = path.as_posix()
    whisper_lib = path.name.startswith("_pywhispercpp") and path.suffix == ".so"
    bundled = "/pywhispercpp/.dylibs/" in text
    if not (whisper_lib or bundled):
        continue
    probe = subprocess.run(["xattr", "-p", "com.apple.quarantine", str(path)], capture_output=True)
    if probe.returncode == 0:
        marked = True
        break
raise SystemExit(0 if marked else 1)
PY
  then
    uv pip install --python .venv/bin/python --only-binary=:all: --reinstall-package pywhispercpp 'pywhispercpp==1.5.1' ||       echo 'Whisper 元件重裝失敗，SenseVoice 仍可使用。' >&2
  fi
fi
mkdir -p models

# LLAMA_INSTALL
install_llama_runtime() {
  local version major minor url sha tmp archive
  [[ $(uname -m) == arm64 ]] || return 0
  version=$(sw_vers -productVersion 2>/dev/null || echo 0)
  major=${version%%.*}
  minor=${version#*.}
  minor=${minor%%.*}
  [[ $major =~ ^[0-9]+$ && $minor =~ ^[0-9]+$ ]] || return 0
  if (( major < 13 || (major == 13 && minor < 3) )); then
    return 0
  fi
  url=${HOLODEX_LLAMA_URL:-https://github.com/ggml-org/llama.cpp/releases/download/b13680/llama-b13680-bin-macos-arm64.tar.gz}
  sha=${HOLODEX_LLAMA_SHA:-411d4a393b41435ed06ebd70cedd5325953700a4e9e55382c94aa5291d52689e}
  tmp=$(mktemp -d)
  archive="$tmp/llama.tar.gz"
  if ! curl -fsSL --retry 2 "$url" -o "$archive"; then
    echo 'llama.cpp 下載失敗，離線翻譯會顯示不可用。請稍後重跑安裝指令。' >&2
    rm -rf "$tmp"
    return 0
  fi
  if ! printf '%s  %s\n' "$sha" "$archive" | shasum -a 256 -c - >/dev/null; then
    echo 'llama.cpp 核對失敗，已保留原有元件。請重跑安裝指令。' >&2
    rm -rf "$tmp"
    return 0
  fi
  mkdir -p "$tmp/out"
  if ! tar -xzf "$archive" -C "$tmp/out"; then
    echo 'llama.cpp 解壓失敗，已保留原有元件。' >&2
    rm -rf "$tmp"
    return 0
  fi
  rm -rf models/llama
  mv "$tmp/out" models/llama
  local binary
  binary=$(find models/llama -name llama-server -type f | head -n 1)
  if [[ -n $binary ]]; then chmod 700 "$binary"; fi
  rm -rf "$tmp"
}
if [[ ${HOLODEX_INSTALL_LIB:-} != 1 ]]; then
  install_llama_runtime
fi
# LLAMA_INSTALL_END

cat > launch <<'SH'
#!/bin/sh
cd "$(dirname "$0")" || exit 1
exec .venv/bin/python -I host.py "$@"
SH
chmod 700 launch

cat > host.py <<'HOSTPY'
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

origin = sys.argv[1].rstrip("/").encode() if len(sys.argv) > 1 else b""


async def app(scope, receive, send):
    if scope["type"] == "websocket" and dict(scope["headers"]).get(b"origin") != origin:
        await send({"type": "websocket.close", "code": 1008})
        return
    if scope["type"] == "websocket" and str(scope.get("path", "")).startswith("/holodex/"):
        import local_models
        await local_models.handle(scope, receive, send)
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


def run():
    global listener
    with socket.create_server(("127.0.0.1", 0)) as listener:
        Server(uvicorn.Config(app, log_level="warning")).run(sockets=[listener])


if __name__ == "__main__":
    run()
HOSTPY

cat > local_models.py <<'LOCALPY'
"""Local Whisper, offline translation, speaker labels, and model downloads.

Generated into the LiveCaption install directory. Transcripts are never printed.
"""
from __future__ import annotations

import asyncio
import ctypes
import ctypes.util
import hashlib
import json
import os
import platform
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import parse_qs

BASE = Path(__file__).resolve().parent
MODELS = BASE / "models"
VOICE_MODELS = ("sensevoice", "whisper-small", "whisper-turbo")
TRANSLATE_TARGETS = ("zh-Hant", "zh", "en", "ja")
SPEAKER_LIMIT = 8
SPEAKER_THRESHOLD = 0.5
QUEUE_LIMIT = 2
LOAD_TIMEOUT = 120
IDLE_TRANSLATE = 120
# Wait for the child, and stop it if the parent closes stdin. Exit with the child's code.
CHILD_GUARD = (
    "import os,select,subprocess,sys\n"
    "quiet=len(sys.argv)>1 and sys.argv[1]=='quiet'\n"
    "args=sys.argv[2:] if quiet else sys.argv[1:]\n"
    "kw={'stdout':subprocess.DEVNULL,'stderr':subprocess.DEVNULL} if quiet else {}\n"
    "proc=subprocess.Popen(args,**kw)\n"
    "fd=sys.stdin.fileno()\n"
    "while True:\n"
    "    code=proc.poll()\n"
    "    if code is not None:\n"
    "        raise SystemExit(code if code>=0 else 1)\n"
    "    ready,_,_=select.select([fd],[],[],0.2)\n"
    "    if ready and not os.read(fd,1024):\n"
    "        proc.terminate()\n"
    "        try:\n"
    "            proc.wait(5)\n"
    "        except Exception:\n"
    "            proc.kill()\n"
    "        code=proc.poll()\n"
    "        raise SystemExit(code if isinstance(code,int) and code>=0 else 1)\n"
)

WHISPER_FILES = {
    "whisper-small": "ggml-small-q5_1.bin",
    "whisper-turbo": "ggml-large-v3-turbo-q5_0.bin",
}

CATALOG = {
    "whisper-small": {
        "label": "Whisper small",
        "license": "MIT",
        "bytes": 190085487,
        "files": [{
            "name": "ggml-small-q5_1.bin",
            "url": "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small-q5_1.bin",
            "sha256": "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
            "bytes": 190085487,
        }],
    },
    "whisper-turbo": {
        "label": "Whisper large-v3-turbo",
        "license": "MIT",
        "bytes": 574041195,
        "files": [{
            "name": "ggml-large-v3-turbo-q5_0.bin",
            "url": "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo-q5_0.bin",
            "sha256": "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
            "bytes": 574041195,
        }],
    },
    "hy-mt3": {
        "label": "Hy-MT3 1.8B",
        "license": "Apache-2.0",
        "bytes": 1348432160,
        "files": [
            {
                "name": "Hy-MT3-1.8B-Q4_K_M.gguf",
                "url": "https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/02969629feae5b30a9c084179517a5de188f8862/Hy-MT3-1.8B-Q4_K_M.gguf",
                "sha256": "bae6e591103654ff43ef0de7d1492f6e6df1f955505f6bb2cc52e86fc399a942",
                "bytes": 1348432160,
            },
        ],
    },
    "speakers": {
        "label": "多人聲分辨",
        "license": "MIT / Apache-2.0",
        "bytes": 6958444 + 28281165,
        "files": [
            {
                "name": "sherpa-onnx-pyannote-segmentation-3-0.tar.bz2",
                "url": "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2",
                "sha256": "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488",
                "bytes": 6958444,
            },
            {
                "name": "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
                "url": "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
                "sha256": "53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b",
                "bytes": 28281165,
            },
        ],
    },
}

# Test hooks. Production code leaves these as None and loads real libraries.
hooks = {
    "main": None,
    "whisper_factory": None,
    "diarize": None,
    "embed": None,
    "decode_whisper": None,
    "translate": None,
    "download": None,
    "platform": None,
    "whisper_files": None,
    "prepare_exec": None,
    "quarantine": None,
}

PREPARE_ITEMS = ("hy-mt3", "whisper-small", "whisper-turbo")
checks: dict[str, dict] = {}
prepare_tasks: dict[str, asyncio.Task] = {}
whisper_files_cache: list[Path] | None = None
RERUN = "請重跑安裝指令"
UNCHECKED = "元件尚未檢查，請開啟設定頁的本機模型，或" + RERUN
PREPARE_TIMEOUT = 120
CHECK_FILE = "component-checks.json"


def _quarantine_marked(path: Path) -> bool:
    if hooks["quarantine"] is not None:
        marked = hooks["quarantine"]
        return str(path) in marked or path in marked
    if sys.platform != "darwin" or not path.exists():
        return False
    libc = ctypes.CDLL(ctypes.util.find_library("c"), use_errno=True)
    getter = libc.getxattr
    getter.argtypes = [
        ctypes.c_char_p, ctypes.c_char_p, ctypes.c_void_p,
        ctypes.c_size_t, ctypes.c_uint32, ctypes.c_int,
    ]
    getter.restype = ctypes.c_ssize_t
    size = getter(str(path).encode(), b"com.apple.quarantine", None, 0, 0, 0)
    return size >= 0


def _site_packages(root: Path) -> list[Path]:
    lib = root / "lib"
    if not lib.is_dir():
        return []
    return [path for path in lib.glob("python*/site-packages") if path.is_dir()]


def whisper_component_files() -> list[Path]:
    global whisper_files_cache
    if hooks["whisper_files"] is not None:
        return [Path(path) for path in hooks["whisper_files"]]
    if whisper_files_cache is not None and all(path.is_file() for path in whisper_files_cache):
        return list(whisper_files_cache)
    found: list[Path] = []
    seen = set()
    roots = [Path(sys.prefix), BASE / ".venv"]
    for root in roots:
        for site in _site_packages(root):
            for path in site.glob("_pywhispercpp*.so"):
                if path.is_file() and path not in seen:
                    seen.add(path)
                    found.append(path)
            dylibs = site / "pywhispercpp" / ".dylibs"
            if dylibs.is_dir():
                for path in dylibs.iterdir():
                    if path.is_file() and path not in seen:
                        seen.add(path)
                        found.append(path)
    whisper_files_cache = found
    return list(found)


def component_files(item: str) -> list[Path]:
    if item == "hy-mt3":
        root = MODELS / "llama"
        if not root.exists():
            return []
        return [path for path in root.rglob("*") if path.is_file()]
    if item in ("whisper-small", "whisper-turbo"):
        return whisper_component_files()
    return []


def quarantined(item: str) -> bool:
    return any(_quarantine_marked(path) for path in component_files(item))


def _main():
    if hooks["main"] is not None:
        return hooks["main"]
    import main
    return main


def _platform():
    if hooks["platform"] is not None:
        return hooks["platform"]
    version = platform.mac_ver()[0] or "0"
    parts = [int(p) for p in version.split(".")[:2] if p.isdigit()]
    while len(parts) < 2:
        parts.append(0)
    return {
        "system": platform.system(),
        "machine": platform.machine(),
        "macos": tuple(parts),
        "whisper": _whisper_importable(),
    }


def _whisper_importable():
    try:
        import pywhispercpp  # noqa: F401
        return True
    except Exception:
        return False


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def unavailable_reason(item: str) -> str | None:
    info = _platform()
    if info["system"] != "Darwin":
        return "僅支援 macOS"
    if item in ("whisper-small", "whisper-turbo", "hy-mt3") and info["machine"] != "arm64":
        return "僅支援 Apple Silicon"
    if item == "hy-mt3" and info["macos"] < (13, 3):
        return "需要 macOS 13.3 或更新版本"
    if item in ("whisper-small", "whisper-turbo") and not info["whisper"]:
        return "Whisper 元件未安裝，請重跑安裝指令"
    if item == "hy-mt3" and not llama_binary().is_file():
        return "缺少 llama.cpp 元件，" + RERUN
    if item in PREPARE_ITEMS and quarantined(item):
        return "元件被系統標記，" + RERUN
    need = CATALOG[item]["bytes"]
    try:
        free = shutil.disk_usage(BASE).free
    except OSError:
        free = 0
    if free < need + 50_000_000 and not item_ready(item):
        return "磁碟空間不足"
    return None


def item_ready(item: str) -> bool:
    if item == "whisper-small":
        return (MODELS / WHISPER_FILES[item]).is_file()
    if item == "whisper-turbo":
        return (MODELS / WHISPER_FILES[item]).is_file()
    if item == "hy-mt3":
        return llama_binary().is_file() and (MODELS / "Hy-MT3-1.8B-Q4_K_M.gguf").is_file()
    if item == "speakers":
        return segmentation_model().is_file() and embedding_model().is_file()
    return False


def llama_binary() -> Path:
    matches = list((MODELS / "llama").rglob("llama-server"))
    return matches[0] if matches else MODELS / "llama" / "llama-server"


def segmentation_model() -> Path:
    return MODELS / "sherpa-onnx-pyannote-segmentation-3-0" / "model.onnx"


def embedding_model() -> Path:
    return MODELS / "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx"


downloads: dict[str, dict] = {}
download_lock = asyncio.Lock()
download_tasks: set[asyncio.Task] = set()
model_pages: set[Ws] = set()


def model_status():
    items = []
    for key, meta in CATALOG.items():
        current = downloads.get(key)
        reason = unavailable_reason(key)
        if current and current.get("state") == "downloading":
            state, extra = "downloading", {"percent": current.get("percent", 0)}
        elif current and current.get("state") == "error":
            state, extra = "failed", {"reason": current.get("reason", "下載失敗")}
        elif reason:
            state, extra = "unavailable", {"reason": reason}
        elif item_ready(key):
            state, extra = "ready", {}
        else:
            state, extra = "missing", {"bytes": meta["bytes"]}
        row = {
            "id": key,
            "label": meta["label"],
            "license": meta["license"],
            "bytes": meta["bytes"],
            "state": state,
            **extra,
        }
        check = visible_check(key)
        if check:
            row["check"] = check
        items.append(row)
    device = whisper_device_label()
    return {"event": "models", "items": items, "whisperDevice": device}


def whisper_device_label():
    if os.environ.get("HOLODEX_WHISPER_CPU") == "1":
        return "CPU（較慢）"
    if _platform()["machine"] == "arm64" and _platform()["whisper"]:
        device = whisper_runtime.get("device")
        if device in ("Metal", "CPU（較慢）", "未確認"):
            return device
        return "未確認"
    return None


whisper_runtime = {"device": None}
whisper_models: dict[str, dict] = {}
whisper_decode_lock = asyncio.Lock()
speaker_runtime = {"diarizer": None, "extractor": None, "users": 0}


def cosine(a, b) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = sum(x * x for x in a) ** 0.5
    nb = sum(y * y for y in b) ** 0.5
    if na == 0 or nb == 0:
        return 0.0
    return dot / (na * nb)


def split_speakers(segments, duration: float):
    """Split one VAD segment. Only overlap of 0.5s or more stays unsplit."""
    cleaned = []
    for start, end, speaker in segments:
        start = max(0.0, float(start))
        end = min(duration, float(end))
        if end - start <= 0:
            continue
        cleaned.append((start, end, str(speaker)))
    cleaned.sort()
    if not cleaned:
        return [{"start": 0.0, "end": duration, "overlap": None, "speaker": None}]
    bounds = {0.0, float(duration)}
    for start, end, _speaker in cleaned:
        bounds.add(start)
        bounds.add(end)
    points = sorted(bounds)
    regions = []
    for left, right in zip(points, points[1:]):
        if right - left <= 1e-6:
            continue
        mid = (left + right) / 2
        active = tuple(sorted({speaker for start, end, speaker in cleaned if start <= mid < end}))
        if regions and regions[-1][2] == active and abs(regions[-1][1] - left) < 1e-6:
            regions[-1] = (regions[-1][0], right, active)
        else:
            regions.append((left, right, active))
    chunks = []
    for start, end, active in regions:
        if len(active) >= 2 and end - start >= 0.5:
            chunks.append({"start": start, "end": end, "overlap": list(active), "speaker": None})
            continue
        if not active:
            # Silence is never decoded alone. SenseVoice invents text for it.
            if chunks:
                chunks[-1]["end"] = end
            continue
        speaker = active[0]
        if chunks and not chunks[-1]["overlap"] and chunks[-1]["speaker"] == speaker:
            chunks[-1]["end"] = end
        else:
            chunks.append({"start": start, "end": end, "overlap": None, "speaker": speaker})
    if chunks:
        chunks[0]["start"] = 0.0
        chunks[-1]["end"] = float(duration)
    return chunks or [{"start": 0.0, "end": duration, "overlap": None, "speaker": None}]


def exclusive_audio(audio, segments, speaker, duration: float):
    """Keep only the samples where this diarization speaker is alone."""
    import numpy as np

    cleaned = []
    for start, end, name in segments:
        start = max(0.0, float(start))
        end = min(duration, float(end))
        if end > start:
            cleaned.append((start, end, str(name)))
    pieces = []
    bounds = {0.0, float(duration)}
    for start, end, _name in cleaned:
        bounds.add(start)
        bounds.add(end)
    points = sorted(bounds)
    for left, right in zip(points, points[1:]):
        if right - left <= 1e-6:
            continue
        mid = (left + right) / 2
        active = {name for start, end, name in cleaned if start <= mid < end}
        if active == {str(speaker)}:
            begin = int(left * 16000)
            finish = max(begin + 1, int(right * 16000))
            pieces.append(np.asarray(audio[begin:finish], dtype=np.float32))
    if not pieces:
        return np.zeros(0, dtype=np.float32), 0.0
    joined = np.concatenate(pieces)
    return joined, len(joined) / 16000.0


class SpeakerGallery:
    def __init__(self):
        self.people: list[dict] = []
        self.labeled = False

    def assign(self, embedding, duration: float) -> str:
        best_id, best_score = "", -1.0
        for person in self.people:
            score = cosine(embedding, person["mean"])
            if score > best_score:
                best_id, best_score = person["id"], score
        if best_score >= SPEAKER_THRESHOLD and best_id:
            person = next(p for p in self.people if p["id"] == best_id)
            count = person["n"]
            person["mean"] = [(m * count + v) / (count + 1) for m, v in zip(person["mean"], embedding)]
            person["n"] = count + 1
            return best_id
        if duration < 1.0 or len(self.people) >= SPEAKER_LIMIT:
            return ""
        new_id = str(len(self.people) + 1)
        self.people.append({"id": new_id, "mean": list(embedding), "n": 1})
        if len(self.people) >= 2:
            self.labeled = True
        return new_id


def enqueue_segment(queue: list, item, limit: int = QUEUE_LIMIT):
    dropped = 0
    queue.append(item)
    while len(queue) > limit:
        queue.pop(0)
        dropped += 1
    return dropped


async def handle(scope, receive, send):
    path = scope.get("path", "")
    if scope.get("type") != "websocket":
        await send({"type": "http.response.start", "status": 404, "headers": []})
        await send({"type": "http.response.body", "body": b""})
        return
    if path == "/holodex/voice":
        await voice_socket(scope, receive, send)
    elif path == "/holodex/translate":
        await translate_socket(scope, receive, send)
    elif path == "/holodex/models":
        await models_socket(scope, receive, send)
    else:
        await send({"type": "websocket.close", "code": 1008})


class Ws:
    def __init__(self, receive, send):
        self.receive = receive
        self.send = send

    async def accept(self):
        message = await self.receive()
        if message.get("type") != "websocket.connect":
            raise ConnectionError("connect")
        await self.send({"type": "websocket.accept"})

    async def close(self, code=1000):
        try:
            await self.send({"type": "websocket.close", "code": code})
        except Exception:
            pass

    async def json(self, payload):
        await self.send({"type": "websocket.send", "text": json.dumps(payload, ensure_ascii=False)})

    async def next(self):
        message = await self.receive()
        if message.get("type") == "websocket.disconnect":
            return None
        return message


def query(scope):
    raw = scope.get("query_string", b"")
    if isinstance(raw, str):
        raw = raw.encode()
    return {key: values[-1] for key, values in parse_qs(raw.decode()).items()}


async def voice_socket(scope, receive, send):
    params = query(scope)
    model = params.get("model", "")
    speakers = params.get("speakers", "")
    ws = Ws(receive, send)
    if model not in VOICE_MODELS or speakers not in ("0", "1"):
        await ws.accept()
        await ws.close(1008)
        return
    reason = voice_unavailable(model, speakers == "1")
    await ws.accept()
    if reason:
        await ws.json({"event": "error", "message": reason})
        await ws.close(1011)
        return

    main = _main()
    sense_speakers = model == "sensevoice" and speakers == "1"
    if sense_speakers:
        main.active_connections += 1
    whisper_held = None
    speakers_held = False
    try:
        if model.startswith("whisper"):
            try:
                await ensure_prepared(model)
            except RuntimeError as error:
                await ws.json({"event": "error", "message": str(error) or UNCHECKED})
                await ws.close(1011)
                return
            whisper_held = await acquire_whisper(model)
        if speakers == "1":
            await acquire_speakers()
            speakers_held = True
        await ws.json({"event": "ready", "device": whisper_device_label() if model.startswith("whisper") else None})
        await run_voice(ws, model, speakers == "1")
    except Exception:
        await ws.json({"event": "error", "message": "本機辨識失敗"})
        await ws.close(1011)
    finally:
        if whisper_held:
            release_whisper(whisper_held)
        if speakers_held:
            release_speakers()
        if sense_speakers:
            main.active_connections = max(0, main.active_connections - 1)
            main.last_active_time = time.time()


def voice_unavailable(model: str, speakers: bool) -> str | None:
    if model.startswith("whisper"):
        reason = unavailable_reason(model)
        if reason:
            return reason
        if not item_ready(model):
            return "請先在設定頁下載 Whisper 模型"
    if speakers:
        reason = unavailable_reason("speakers")
        if reason:
            return reason
        if not item_ready("speakers"):
            return "請先在設定頁下載多人聲模型"
    return None


async def run_voice(ws: Ws, model: str, speakers: bool):
    import numpy as np

    main = _main()
    vad = main.create_vad()
    pending: list = []
    gallery = SpeakerGallery()
    dropped = 0
    closed = False

    async def worker():
        nonlocal dropped
        while not closed:
            if not pending:
                await asyncio.sleep(0.01)
                continue
            samples = pending.pop(0)
            try:
                payload = await decode_segment(model, samples, speakers, gallery)
            except Exception:
                await ws.json({"event": "error", "message": "本機辨識失敗"})
                continue
            if payload and payload.get("text_raw"):
                await ws.json(payload)

    task = asyncio.create_task(worker())
    try:
        while True:
            message = await ws.next()
            if message is None:
                break
            data = message.get("bytes")
            if not data:
                continue
            pcm = np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0
            vad.accept_waveform(pcm)
            while not vad.empty():
                segment = vad.front
                samples = list(segment.samples)
                vad.pop()
                if samples:
                    dropped += enqueue_segment(pending, samples)
    finally:
        closed = True
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass


async def decode_segment(model: str, samples, speakers: bool, gallery: SpeakerGallery):
    import numpy as np

    audio = np.asarray(samples, dtype=np.float32)
    duration = len(audio) / 16000.0
    chunks = [{"start": 0.0, "end": duration, "overlap": None, "speaker": None}]

    lines, labels, languages = [], [], []
    diarized = await diarize(audio) if speakers else []
    if speakers:
        chunks = split_speakers(diarized, duration)
    for chunk in chunks:
        start = int(chunk["start"] * 16000)
        end = max(start + 1, int(chunk["end"] * 16000))
        piece = audio[start:end]
        text, language = await recognize(model, piece)
        if not text:
            continue
        label = ""
        if speakers:
            if chunk.get("overlap"):
                ids = []
                for speaker in chunk["overlap"]:
                    exclusive, span = exclusive_audio(audio, diarized, speaker, duration)
                    if span <= 0:
                        continue
                    assigned = gallery.assign(await embed(exclusive), span)
                    if assigned and assigned not in ids:
                        ids.append(assigned)
                if len(ids) >= 2:
                    label = "、".join(ids)
                elif ids:
                    label = ids[0]
            else:
                label = gallery.assign(await embed(piece), (end - start) / 16000.0)
        lines.append(text)
        labels.append(label)
        languages.append(language)

    if not lines:
        return None
    payload = {"event": "subtitle", "text_raw": "\n".join(lines)}
    if speakers and gallery.labeled:
        payload["speakers"] = labels
    if model.startswith("whisper") and languages and all(lang and lang == languages[0] for lang in languages):
        payload["language"] = languages[0]
    return payload


async def recognize(model: str, samples):
    if model == "sensevoice":
        main = _main()
        await main.ensure_models_loaded()
        text = await asyncio.to_thread(main.decode_audio_sync, samples)
        return main.clean_sense_voice_text(text), ""
    return await decode_whisper_locked(model, samples)


async def decode_whisper_locked(model: str, samples):
    """Keep the decode lock until the worker thread really finishes."""
    await whisper_decode_lock.acquire()
    if hooks["decode_whisper"] is not None:
        task = asyncio.ensure_future(hooks["decode_whisper"](model, samples))
    else:
        task = asyncio.ensure_future(asyncio.to_thread(decode_whisper_sync, model, samples))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        try:
            await asyncio.shield(task)
        except Exception:
            pass
        raise
    finally:
        whisper_decode_lock.release()


def decode_whisper_sync(model: str, samples):
    import numpy as np

    entry = whisper_models.get(model)
    if not entry:
        raise RuntimeError("whisper missing")
    audio = np.asarray(samples, dtype=np.float32)
    engine = entry["model"]
    segments = engine.transcribe(audio, language="", detect_language=False)
    text = "".join(segment.text for segment in segments).strip()
    language = ""
    try:
        import _pywhispercpp as pw
        language = pw.whisper_lang_str(pw.whisper_full_lang_id(engine._ctx))
    except Exception:
        language = ""
    return text, language


async def acquire_whisper(name: str):
    entry = whisper_models.get(name)
    if entry is None:
        factory = hooks["whisper_factory"] or load_whisper
        loaded = await asyncio.to_thread(factory, name)
        entry = whisper_models.get(name)
        if entry is None:
            whisper_models[name] = {"model": loaded, "users": 0}
            entry = whisper_models[name]
    entry["users"] += 1
    return name


def release_whisper(name: str):
    entry = whisper_models.get(name)
    if not entry:
        return
    entry["users"] -= 1
    if entry["users"] <= 0:
        whisper_models.pop(name, None)


def metal_in_use(log_text: str) -> bool:
    lowered = log_text.lower()
    return (
        "ggml_metal_init: found device" in lowered
        or "ggml_metal_init: picking default device" in lowered
        or "using metal backend" in lowered
    )


def load_whisper(name: str):
    from pywhispercpp.model import Model

    path = str(MODELS / WHISPER_FILES[name])
    force_cpu = os.environ.get("HOLODEX_WHISPER_CPU") == "1"
    log_file = None
    try:
        log_target = None
        if not force_cpu:
            handle = tempfile.NamedTemporaryFile("w+", delete=False)
            log_file = handle.name
            handle.close()
            log_target = log_file
        model = Model(
            path,
            n_threads=4,
            redirect_whispercpp_logs_to=log_target,
            print_progress=False,
            print_realtime=False,
            print_timestamps=False,
            context_params={"use_gpu": not force_cpu},
        )
        if force_cpu:
            whisper_runtime["device"] = "CPU（較慢）"
        else:
            text = ""
            if log_file:
                try:
                    text = Path(log_file).read_text(errors="replace")
                except OSError:
                    text = ""
            whisper_runtime["device"] = "Metal" if metal_in_use(text) else "未確認"
        return model
    except Exception:
        model = Model(
            path,
            n_threads=4,
            redirect_whispercpp_logs_to=None,
            print_progress=False,
            context_params={"use_gpu": False},
        )
        whisper_runtime["device"] = "CPU（較慢）"
        return model
    finally:
        if log_file:
            Path(log_file).unlink(missing_ok=True)


async def acquire_speakers():
    speaker_runtime["users"] += 1
    if speaker_runtime["diarizer"] is None and hooks["diarize"] is None:
        await asyncio.to_thread(load_speakers)


def release_speakers():
    speaker_runtime["users"] = max(0, speaker_runtime["users"] - 1)
    if speaker_runtime["users"] == 0:
        speaker_runtime["diarizer"] = None
        speaker_runtime["extractor"] = None


def load_speakers():
    import sherpa_onnx

    config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
        segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
            pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(
                model=str(segmentation_model()),
            ),
        ),
        embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(embedding_model())),
        clustering=sherpa_onnx.FastClusteringConfig(num_clusters=-1, threshold=0.5),
        min_duration_on=0.3,
        min_duration_off=0.5,
    )
    if not config.validate():
        raise RuntimeError("speaker models")
    speaker_runtime["diarizer"] = sherpa_onnx.OfflineSpeakerDiarization(config)
    speaker_runtime["extractor"] = sherpa_onnx.SpeakerEmbeddingExtractor(
        sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(embedding_model()))
    )


async def diarize(audio):
    if hooks["diarize"] is not None:
        return await hooks["diarize"](audio)
    return await asyncio.to_thread(diarize_sync, audio)


def diarize_sync(audio):
    diarizer = speaker_runtime["diarizer"]
    result = diarizer.process(audio).sort_by_start_time()
    segments = []
    try:
        iterator = list(result)
    except TypeError:
        iterator = [result[i] for i in range(result.num_segments)]
    for item in iterator:
        segments.append((item.start, item.end, item.speaker))
    return segments


async def embed(audio):
    if hooks["embed"] is not None:
        return await hooks["embed"](audio)
    return await asyncio.to_thread(embed_sync, audio)


def embed_sync(audio):
    extractor = speaker_runtime["extractor"]
    stream = extractor.create_stream()
    stream.accept_waveform(16000, audio)
    stream.input_finished()
    return list(extractor.compute(stream))


# --- translation ---

llama = {"proc": None, "dir": None, "sock": None, "ready": None, "loading": False, "users": 0}
translate_jobs: dict = {}
http_calls: dict = {}


def llama_args(binary: str, model: str, sock: str):
    return [
        binary, "-m", model, "--host", sock,
        "--offline", "--no-ui", "--no-slots", "-np", "1", "-c", "4096",
    ]


def translation_prompt(text: str, target: str) -> str:
    names = {
        "zh-Hant": ("繁體中文", "Traditional Chinese"),
        "zh": ("簡體中文", "Simplified Chinese"),
        "en": ("英語", "English"),
        "ja": ("日語", "Japanese"),
    }
    zh_name, en_name = names[target]
    if target in ("zh-Hant", "zh"):
        return f"将以下文本翻译为{zh_name}，注意只需要输出翻译后的结果，不要额外解释：\n{text}"
    return (
        f"Translate the following text into {en_name}. "
        f"Note that you should only output the translated result without any additional explanation:\n{text}"
    )


async def translate_socket(scope, receive, send):
    ws = Ws(receive, send)
    await ws.accept()
    llama["users"] += 1
    owned = set()
    try:
        while True:
            message = await ws.next()
            if message is None:
                break
            raw = message.get("text")
            if not raw:
                continue
            try:
                payload = json.loads(raw)
            except json.JSONDecodeError:
                continue
            if payload.get("prepare"):
                try:
                    if hooks["translate"] is None:
                        await ensure_llama(ws)
                    await ws.json({"event": "ready"})
                except Exception as error:
                    await ws.json({"event": "error", "error": str(error) or "local-unavailable"})
                continue
            if "cancel" in payload:
                cancel_job(str(payload["cancel"]))
                continue
            req_id = str(payload.get("id", ""))
            text = payload.get("text", "")
            target = payload.get("target", "")
            source = payload.get("source", "")
            if not req_id or not isinstance(text, str) or target not in TRANSLATE_TARGETS:
                await ws.json({"id": req_id, "error": "local-failed"})
                continue
            owned.add(req_id)
            task = asyncio.create_task(run_translate(ws, req_id, text, source, target))
            translate_jobs[req_id] = task
    finally:
        for req_id in list(owned):
            cancel_job(req_id)
        llama["users"] = max(0, llama["users"] - 1)
        if llama["users"] == 0 and not llama["loading"]:
            stop_llama()


def cancel_job(req_id: str):
    conn = http_calls.pop(req_id, None)
    if conn is not None:
        # close() alone leaves the reader thread holding the connection open.
        try:
            conn.sock.shutdown(socket.SHUT_RDWR)
        except (AttributeError, OSError):
            pass
        try:
            conn.close()
        except Exception:
            pass
    task = translate_jobs.pop(req_id, None)
    if task and not task.done():
        task.cancel()


async def run_translate(ws: Ws, req_id: str, text: str, source: str, target: str):
    try:
        if hooks["translate"] is not None:
            result = await hooks["translate"](text, source, target)
        else:
            await ensure_llama(ws)
            result = await call_llama(text, target, req_id)
        if target == "zh-Hant":
            result = to_traditional(result)
        await ws.json({"id": req_id, "text": result})
    except asyncio.CancelledError:
        raise
    except Exception:
        await ws.json({"id": req_id, "error": "local-failed"})
    finally:
        translate_jobs.pop(req_id, None)


def to_traditional(text: str) -> str:
    try:
        main = _main()
        converter = getattr(main, "cc_s2t", None)
        if converter is not None:
            return converter.convert(text)
    except Exception:
        pass
    return text


async def ensure_llama(ws: Ws | None = None):
    reason = unavailable_reason("hy-mt3")
    if reason:
        raise RuntimeError(reason)
    if not item_ready("hy-mt3"):
        raise RuntimeError("請先在設定頁下載離線翻譯模型")
    await ensure_prepared("hy-mt3")
    if llama["ready"] and llama["proc"] and llama["proc"].poll() is None:
        return
    if llama["ready"] is None:
        llama["loading"] = True
        llama["ready"] = asyncio.get_running_loop().create_future()
        asyncio.create_task(start_llama())
    if ws is not None:
        await ws.json({"event": "loading"})
    try:
        await asyncio.wait_for(asyncio.shield(llama["ready"]), LOAD_TIMEOUT)
    except asyncio.TimeoutError:
        stop_llama()
        raise RuntimeError("local-timeout")
    finally:
        llama["loading"] = False


async def start_llama():
    future = llama["ready"]
    try:
        sock_dir = tempfile.mkdtemp(prefix="holodex-llama-")
        os.chmod(sock_dir, 0o700)
        sock = str(Path(sock_dir) / "llama.sock")
        binary = str(llama_binary())
        model = str(MODELS / "Hy-MT3-1.8B-Q4_K_M.gguf")
        args = llama_args(binary, model, sock)
        proc = subprocess.Popen(
            [sys.executable, "-c", CHILD_GUARD, "quiet", *args],
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        llama.update(proc=proc, dir=sock_dir, sock=sock)
        deadline = time.time() + LOAD_TIMEOUT
        while time.time() < deadline:
            if proc.poll() is not None:
                raise RuntimeError("llama exited")
            if Path(sock).exists() and await llama_healthy(sock):
                if future and not future.done():
                    future.set_result(True)
                return
            await asyncio.sleep(0.2)
        raise RuntimeError("llama timeout")
    except Exception as error:
        stop_llama()
        if future and not future.done():
            future.set_exception(error)


async def llama_healthy(sock: str) -> bool:
    try:
        reader, writer = await asyncio.open_unix_connection(sock)
        writer.write(b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        await writer.drain()
        data = await asyncio.wait_for(reader.read(64), 1)
        writer.close()
        await writer.wait_closed()
        return b"200" in data or b"ok" in data.lower()
    except Exception:
        return False


async def call_llama(text: str, target: str, req_id: str = "") -> str:
    import http.client

    sock = llama["sock"]
    body = json.dumps({
        "messages": [{"role": "user", "content": translation_prompt(text, target)}],
        "max_tokens": 256,
        "temperature": 0.7,
        "top_p": 0.6,
        "top_k": 20,
        "repeat_penalty": 1.05,
        "stream": False,
    }).encode()

    conn = http.client.HTTPConnection("localhost")
    conn.auto_open = 0  # A cancelled request must not reconnect over TCP.
    conn.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    if req_id:
        http_calls[req_id] = conn

    def request():
        try:
            conn.sock.connect(sock)
            conn.request("POST", "/v1/chat/completions", body=body, headers={"Content-Type": "application/json"})
            response = conn.getresponse()
            raw = response.read()
            if response.status != 200:
                raise RuntimeError("llama http")
            payload = json.loads(raw.decode())
            choices = payload.get("choices") or []
            message = (choices[0].get("message") or {}) if choices else {}
            return str(message.get("content") or "").strip()
        finally:
            if req_id and http_calls.get(req_id) is conn:
                http_calls.pop(req_id, None)
            try:
                conn.close()
            except Exception:
                pass

    return await asyncio.to_thread(request)


def stop_llama():
    proc = llama.get("proc")
    if proc and proc.stdin:
        try:
            proc.stdin.close()
        except Exception:
            pass
    if proc and proc.poll() is None:
        try:
            proc.wait(timeout=3)
        except Exception:
            proc.kill()
    directory = llama.get("dir")
    if directory:
        shutil.rmtree(directory, ignore_errors=True)
    llama.update(proc=None, dir=None, sock=None, ready=None, loading=False)


# --- models socket ---

async def models_socket(scope, receive, send):
    ws = Ws(receive, send)
    await ws.accept()
    await ws.json(model_status())
    watcher = asyncio.create_task(push_status(ws))
    model_pages.add(ws)
    try:
        while True:
            message = await ws.next()
            if message is None:
                break
            raw = message.get("text")
            if not raw:
                continue
            try:
                payload = json.loads(raw)
            except json.JSONDecodeError:
                continue
            prepared = payload.get("prepare")
            if prepared is not None:
                result = await prepare_item(str(prepared))
                await ws.json({"event": "prepare", "id": str(prepared), **result})
                await ws.json(model_status())
                continue
            item = payload.get("download")
            if item in CATALOG:
                task = asyncio.create_task(download_item(item))
                download_tasks.add(task)
                task.add_done_callback(download_tasks.discard)
    finally:
        model_pages.discard(ws)
        if not model_pages:
            for task in list(download_tasks):
                task.cancel()
        watcher.cancel()
        try:
            await watcher
        except asyncio.CancelledError:
            pass


async def push_status(ws: Ws):
    last = None
    while True:
        status = model_status()
        encoded = json.dumps(status, sort_keys=True)
        if encoded != last:
            last = encoded
            await ws.json(status)
        await asyncio.sleep(0.4)


async def download_item(item: str):
    async with download_lock:
        if downloads.get(item, {}).get("state") == "downloading":
            return
        reason = unavailable_reason(item)
        if reason:
            downloads[item] = {"state": "error", "reason": reason}
            return
        downloads[item] = {"state": "downloading", "percent": 0}
    try:
        MODELS.mkdir(parents=True, exist_ok=True)
        files = CATALOG[item]["files"]
        for index, meta in enumerate(files):
            await fetch_file(item, meta, index, len(files))
        unpack_item(item)
        downloads.pop(item, None)
    except asyncio.CancelledError:
        downloads.pop(item, None)
        raise
    except Exception as error:
        reason = {
            "sha": "檔案核對失敗",
            "partial": "下載中斷，重試會從中斷處繼續",
        }.get(str(error), "下載失敗，請檢查網路後重試")
        downloads[item] = {"state": "error", "reason": reason}


async def fetch_file(item: str, meta: dict, index: int, total: int):
    if hooks["download"] is not None:
        await hooks["download"](item, meta)
        return
    dest = MODELS / meta["name"]
    partial = dest.with_suffix(dest.suffix + ".part")
    if dest.is_file() and sha256_file(dest) == meta["sha256"]:
        downloads[item] = {"state": "downloading", "percent": int((index + 1) * 100 / total)}
        return
    def size():
        return partial.stat().st_size if partial.is_file() else 0

    if size() < meta["bytes"]:
        # No --retry: with -C - curl then reports a cut transfer as success.
        proc = subprocess.Popen(
            [sys.executable, "-c", CHILD_GUARD, "curl", "-L", "--fail", "-C", "-",
             "-o", str(partial), meta["url"]],
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            while proc.poll() is None:
                frac = min(0.99, size() / max(1, meta["bytes"]))
                downloads[item] = {"state": "downloading", "percent": int(((index + frac) * 100) / total)}
                await asyncio.sleep(0.4)
        finally:
            if proc.stdin:
                try:
                    proc.stdin.close()
                except Exception:
                    pass
            if proc.poll() is None:
                # The guard needs up to 5 s to stop curl. Killing it first would orphan curl.
                try:
                    await asyncio.to_thread(proc.wait, 6)
                except subprocess.TimeoutExpired:
                    proc.kill()
    if size() < meta["bytes"]:
        raise RuntimeError("partial" if size() else "download")
    if sha256_file(partial) != meta["sha256"]:
        partial.unlink(missing_ok=True)
        dest.unlink(missing_ok=True)
        raise RuntimeError("sha")
    partial.replace(dest)


def run_prepare(item: str) -> None:
    if hooks["prepare_exec"] is not None:
        hooks["prepare_exec"](item)
        return
    if item == "hy-mt3":
        command = [str(llama_binary()), "--version"]
    else:
        command = [sys.executable, "-c", "import _pywhispercpp"]
    completed = subprocess.run(
        command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=PREPARE_TIMEOUT, check=False,
    )
    if completed.returncode != 0:
        raise RuntimeError("prepare failed")


def component_fingerprint(item: str) -> dict:
    files = {}
    for path in sorted(component_files(item), key=lambda entry: str(entry)):
        try:
            stat = path.stat()
        except OSError:
            continue
        try:
            key = str(path.resolve().relative_to(BASE.resolve()))
        except ValueError:
            key = str(path.resolve())
        files[key] = {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns}
    return files


def _check_path() -> Path:
    return BASE / CHECK_FILE


def _read_saved_checks() -> dict:
    path = _check_path()
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError, UnicodeError):
        return {}
    return data if isinstance(data, dict) else {}


def _write_saved_check(item: str, record: dict) -> None:
    data = _read_saved_checks()
    data[item] = record
    path = _check_path()
    temporary = path.with_suffix(".tmp")
    try:
        temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2))
        temporary.replace(path)
    except OSError:
        temporary.unlink(missing_ok=True)


def stored_check(item: str) -> dict | None:
    current = checks.get(item)
    if current and current.get("state") == "checking":
        return current
    record = current if current and current.get("state") in ("ready", "failed") else None
    if record is None:
        saved = _read_saved_checks().get(item)
        if isinstance(saved, dict) and saved.get("state") in ("ready", "failed"):
            record = saved
            checks[item] = saved
    if not record:
        return None
    if record.get("files") != component_fingerprint(item):
        checks.pop(item, None)
        return None
    return record


def visible_check(item: str) -> dict | None:
    if item not in PREPARE_ITEMS:
        return None
    record = stored_check(item)
    if not record:
        return None
    shown = {"state": record["state"]}
    if record.get("reason"):
        shown["reason"] = record["reason"]
    return shown


def remember_check(item: str, state: str, reason: str | None = None) -> None:
    record = {"state": state, "files": component_fingerprint(item)}
    if reason:
        record["reason"] = reason
    checks[item] = record
    _write_saved_check(item, record)


async def prepare_item(item: str) -> dict:
    if item not in PREPARE_ITEMS:
        return {"ok": False, "reason": "不支援的引擎"}
    current = prepare_tasks.get(item)
    if current is not None:
        return await current
    task = asyncio.create_task(_prepare_item(item))
    prepare_tasks[item] = task
    try:
        return await task
    finally:
        if prepare_tasks.get(item) is task:
            prepare_tasks.pop(item, None)


async def _prepare_item(item: str) -> dict:
    checks[item] = {"state": "checking"}
    reason = unavailable_reason(item)
    if reason:
        remember_check(item, "failed", reason)
        return {"ok": False, "reason": reason}
    try:
        await asyncio.wait_for(asyncio.to_thread(run_prepare, item), PREPARE_TIMEOUT)
    except Exception:
        reason = "元件檢查失敗，" + RERUN
        remember_check(item, "failed", reason)
        return {"ok": False, "reason": reason}
    if quarantined(item):
        reason = "元件被系統標記，" + RERUN
        remember_check(item, "failed", reason)
        return {"ok": False, "reason": reason}
    remember_check(item, "ready")
    return {"ok": True}


async def ensure_prepared(item: str):
    reason = unavailable_reason(item)
    if reason:
        raise RuntimeError(reason)
    pending = prepare_tasks.get(item)
    if pending is not None:
        result = await pending
        if result.get("ok"):
            return
        raise RuntimeError(result.get("reason") or ("元件檢查失敗，" + RERUN))
    current = stored_check(item) or {}
    if current.get("state") == "ready":
        return
    if current.get("state") == "failed":
        raise RuntimeError(current.get("reason") or ("元件檢查失敗，" + RERUN))
    raise RuntimeError(UNCHECKED)


def unpack_item(item: str):
    if item == "speakers":
        archive = MODELS / "sherpa-onnx-pyannote-segmentation-3-0.tar.bz2"
        with tarfile.open(archive, "r:bz2") as tar:
            tar.extractall(MODELS)
LOCALPY

.venv/bin/python - <<'PY'
import asyncio
import sys

import local_models as models


async def prepare_installed():
    info = models._platform()
    if info.get("system") != "Darwin" or info.get("machine") != "arm64":
        return
    items = []
    if info.get("macos", (0, 0)) >= (13, 3) and models.llama_binary().is_file():
        items.append("hy-mt3")
    if info.get("whisper"):
        items.extend(("whisper-small", "whisper-turbo"))
    for item in items:
        result = await models.prepare_item(item)
        if result.get("ok"):
            print(item + " 元件可用")
        else:
            print(result.get("reason") or (item + " 元件檢查失敗"), file=sys.stderr)


try:
    asyncio.run(prepare_installed())
except Exception as error:
    print("元件檢查失敗：" + str(error) + "。請開啟設定頁的本機模型，或重跑安裝指令。", file=sys.stderr)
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
echo 'LiveCaption 安裝完成。請重新整理播放頁和設定頁後再試。回到影片，按播放器翻譯鍵即可啟動。已安裝的使用者需重跑本指令，才能使用 Whisper、離線翻譯與多人聲。'
