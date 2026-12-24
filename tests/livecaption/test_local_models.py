import asyncio
import hashlib
import http.server
import importlib.util
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
INSTALLER = (ROOT / "public" / "install-livecaption.sh").read_text()


def extract(marker, end):
    start = INSTALLER.index(f"<<'{marker}'\n") + len(f"<<'{marker}'\n")
    stop = INSTALLER.index(f"\n{end}\n", start)
    return INSTALLER[start:stop] + "\n"


class FakeMain:
    active_connections = 0
    last_active_time = None
    loads = 0

    class Vad:
        def __init__(self):
            self.chunks = []
            self.ready = []

        def accept_waveform(self, pcm):
            self.ready.append(list(pcm))

        def empty(self):
            return not self.ready

        @property
        def front(self):
            samples = self.ready[0]
            return type("Seg", (), {"samples": samples})()

        def pop(self):
            self.ready.pop(0)

    @staticmethod
    def create_vad():
        return FakeMain.Vad()

    @staticmethod
    async def ensure_models_loaded():
        FakeMain.loads += 1

    @staticmethod
    def decode_audio_sync(samples):
        return "sense"

    @staticmethod
    def clean_sense_voice_text(text):
        return text

    class App:
        async def __call__(self, scope, receive, send):
            await send({"type": "websocket.close", "code": 1000})

    app = App()
    cc_s2t = None


def load_modules(directory: Path):
    (directory / "main.py").write_text("raise RuntimeError('stub')\n")
    (directory / "host.py").write_text(extract("HOSTPY", "HOSTPY"))
    (directory / "local_models.py").write_text(extract("LOCALPY", "LOCALPY"))
    sys.path.insert(0, str(directory))
    sys.modules["main"] = FakeMain
    spec = importlib.util.spec_from_file_location("local_models", directory / "local_models.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.hooks["main"] = FakeMain
    module.BASE = directory
    module.MODELS = directory / "models"
    module.MODELS.mkdir()
    return module


class LocalModelsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.models = load_modules(self.dir)

    def tearDown(self):
        self.tmp.cleanup()
        sys.modules.pop("local_models", None)
        sys.modules.pop("main", None)

    def test_installer_pins_offline_llama_and_hides_logs(self):
        args = self.models.llama_args("/bin/llama-server", "/m.gguf", "/tmp/hdx/llama.sock")
        self.assertIn("--offline", args)
        self.assertIn("--no-ui", args)
        self.assertTrue(args[args.index("--host") + 1].endswith(".sock"))
        self.assertNotIn("--port", args)
        source = extract("LOCALPY", "LOCALPY")
        self.assertIn("stdout=subprocess.DEVNULL", source)
        self.assertIn("stderr=subprocess.DEVNULL", source)
        host = extract("HOSTPY", "HOSTPY")
        self.assertIn('dict(scope["headers"]).get(b"origin") != origin', host)
        self.assertIn("/holodex/", host)

    def test_queue_drops_oldest_and_sha_mismatch_is_rejected(self):
        queue = []
        self.models.enqueue_segment(queue, "a")
        self.models.enqueue_segment(queue, "b")
        dropped = self.models.enqueue_segment(queue, "c")
        self.assertEqual(dropped, 1)
        self.assertEqual(queue, ["b", "c"])
        path = self.dir / "bad.bin"
        path.write_bytes(b"nope")
        self.assertNotEqual(self.models.sha256_file(path), "0" * 64)

    def test_speaker_split_overlap_and_gallery_are_per_connection(self):
        duration = 3.0
        overlapped = self.models.split_speakers([(0, 2, 0), (1.2, 3, 1)], duration)
        self.assertEqual(len(overlapped), 3)
        self.assertIsNone(overlapped[0]["overlap"])
        self.assertEqual(overlapped[1]["overlap"], ["0", "1"])
        self.assertAlmostEqual(overlapped[1]["start"], 1.2)
        self.assertAlmostEqual(overlapped[1]["end"], 2.0)
        self.assertIsNone(overlapped[2]["overlap"])
        split = self.models.split_speakers([(0, 1.2, 0), (1.2, 3, 1)], duration)
        self.assertEqual(len(split), 2)
        first = self.models.SpeakerGallery()
        second = self.models.SpeakerGallery()
        a = [1.0, 0.0]
        b = [0.0, 1.0]
        self.assertEqual(first.assign(a, 1.5), "1")
        self.assertFalse(first.labeled)
        self.assertEqual(first.assign(b, 1.5), "2")
        self.assertTrue(first.labeled)
        self.assertEqual(first.assign(a, 1.5), "1")
        self.assertEqual(second.assign(a, 1.5), "1")
        self.assertEqual(len(second.people), 1)

    def test_whisper_models_do_not_replace_each_other(self):
        self.models.whisper_models["whisper-small"] = {"model": "small", "users": 1}
        self.models.whisper_models["whisper-turbo"] = {"model": "turbo", "users": 1}
        self.models.release_whisper("whisper-small")
        self.assertNotIn("whisper-small", self.models.whisper_models)
        self.assertEqual(self.models.whisper_models["whisper-turbo"]["model"], "turbo")

    def test_invalid_voice_query_is_rejected(self):
        async def run():
            incoming = asyncio.Queue()
            outgoing = []

            async def receive():
                return await incoming.get()

            async def send(message):
                outgoing.append(message)

            await incoming.put({"type": "websocket.connect"})
            await self.models.handle(
                {"type": "websocket", "path": "/holodex/voice", "query_string": b"model=cloud&speakers=0"},
                receive,
                send,
            )
            self.assertEqual(outgoing[-1]["code"], 1008)

        asyncio.run(run())

    def test_sensevoice_speaker_path_counts_connections_and_reloads(self):
        async def run():
            FakeMain.active_connections = 0
            FakeMain.loads = 0
            self.models.hooks["platform"] = {
                "system": "Darwin", "machine": "arm64", "macos": (14, 0), "whisper": True,
            }
            (self.models.MODELS / "sherpa-onnx-pyannote-segmentation-3-0").mkdir()
            (self.models.MODELS / "sherpa-onnx-pyannote-segmentation-3-0" / "model.onnx").write_bytes(b"x")
            (self.models.MODELS / "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx").write_bytes(b"x")

            async def diarize(audio):
                return [(0, 1.2, 0), (1.2, 2.4, 1)]

            async def embed(audio):
                return [1.0, 0.0] if float(audio[0]) >= 0 else [0.0, 1.0]

            self.models.hooks["diarize"] = diarize
            self.models.hooks["embed"] = embed
            incoming = asyncio.Queue()
            outgoing = []

            async def receive():
                return await incoming.get()

            async def send(message):
                outgoing.append(message)

            task = asyncio.create_task(self.models.handle(
                {"type": "websocket", "path": "/holodex/voice", "query_string": b"model=sensevoice&speakers=1"},
                receive,
                send,
            ))
            await incoming.put({"type": "websocket.connect"})
            await asyncio.sleep(0.05)
            self.assertEqual(FakeMain.active_connections, 1)
            import array
            pcm = array.array("h", [1000] * 1600).tobytes()
            await incoming.put({"type": "websocket.receive", "bytes": pcm})
            await asyncio.sleep(0.1)
            await incoming.put({"type": "websocket.disconnect"})
            await task
            self.assertEqual(FakeMain.active_connections, 0)
            self.assertGreaterEqual(FakeMain.loads, 1)

        asyncio.run(run())

    def test_cancel_stops_a_running_translation(self):
        async def run():
            started = asyncio.Event()
            released = asyncio.Event()

            async def translate(text, source, target):
                started.set()
                await released.wait()
                return "done"

            self.models.hooks["translate"] = translate
            incoming = asyncio.Queue()
            outgoing = []

            async def receive():
                return await incoming.get()

            async def send(message):
                outgoing.append(message)

            task = asyncio.create_task(self.models.handle(
                {"type": "websocket", "path": "/holodex/translate", "query_string": b""},
                receive,
                send,
            ))
            await incoming.put({"type": "websocket.connect"})
            await incoming.put({"type": "websocket.receive", "text": json.dumps({
                "id": "1", "text": "hello", "source": "en", "target": "zh-Hant",
            })})
            await started.wait()
            await incoming.put({"type": "websocket.receive", "text": json.dumps({"cancel": "1"})})
            await asyncio.sleep(0.05)
            self.assertNotIn("1", self.models.translate_jobs)
            released.set()
            await incoming.put({"type": "websocket.disconnect"})
            await task
            texts = [json.loads(item["text"]) for item in outgoing if item.get("type") == "websocket.send"]
            self.assertFalse(any(item.get("text") == "done" for item in texts))

        asyncio.run(run())

    def test_cancel_disconnects_llama_so_the_next_sentence_does_not_wait(self):
        """One real Unix socket server that computes one sentence at a time, like llama-server -np 1."""
        path = str(self.dir / "llama.sock")
        server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        server.bind(path)
        server.listen()
        computing = threading.Event()
        hung_up = []

        def serve():
            while True:
                try:
                    conn, _ = server.accept()
                except OSError:
                    return
                with conn:
                    request = b""
                    while b"\r\n\r\n" not in request:
                        request += conn.recv(65536)
                    head, _, body = request.partition(b"\r\n\r\n")
                    length = int(head.lower().split(b"content-length: ")[1].split(b"\r\n")[0])
                    while len(body) < length:
                        body += conn.recv(65536)
                    if b"slow" in body:
                        computing.set()
                        conn.settimeout(3)
                        try:
                            hung_up.append(conn.recv(1) == b"")
                        except socket.timeout:
                            hung_up.append(False)
                        continue
                    reply = json.dumps({"choices": [{"message": {"content": "ok"}}]}).encode()
                    conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n" % len(reply) + reply)

        threading.Thread(target=serve, daemon=True).start()
        self.addCleanup(server.close)
        self.models.llama["sock"] = path

        async def run():
            slow = asyncio.create_task(self.models.call_llama("slow", "en", "1"))
            self.models.translate_jobs["1"] = slow
            await asyncio.to_thread(computing.wait, 2)
            started = time.monotonic()
            self.models.cancel_job("1")
            self.assertEqual(await self.models.call_llama("next", "en", "2"), "ok")
            self.assertLess(time.monotonic() - started, 1)
            with self.assertRaises(asyncio.CancelledError):
                await slow

        asyncio.run(run())
        self.assertEqual(hung_up, [True])
        self.assertEqual(self.models.http_calls, {})

    def serve_download(self, cut=0, trickle=False):
        """Real HTTP server with Range support. cut: bytes sent before the first request is dropped."""
        data = os.urandom(200_000)
        ranges = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_GET(self):
                wanted = self.headers.get("Range")
                ranges.append(wanted)
                start = int(wanted[6:].rstrip("-")) if wanted else 0
                self.send_response(206 if wanted else 200)
                self.send_header("Content-Length", str(len(data) - start))
                if wanted:
                    self.send_header("Content-Range", f"bytes {start}-{len(data) - 1}/{len(data)}")
                self.end_headers()
                if trickle and len(ranges) == 1:
                    try:
                        for at in range(0, len(data), 1000):
                            self.wfile.write(data[at:at + 1000])
                            time.sleep(0.05)
                    except OSError:
                        pass
                    return
                self.wfile.write(data[start:cut] if cut and len(ranges) == 1 else data[start:])

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_port}/model.bin"
        self.addCleanup(subprocess.run, ["pkill", "-f", url])
        meta = {"name": "model.bin", "url": url, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}
        self.models.hooks["platform"] = {
            "system": "Darwin", "machine": "arm64", "macos": (14, 0), "whisper": True,
        }
        self.models.CATALOG["whisper-small"]["files"] = [meta]
        return data, ranges, url

    def test_cut_download_keeps_the_part_and_resumes(self):
        data, ranges, _url = self.serve_download(cut=120_000)
        part = self.models.MODELS / "model.bin.part"
        asyncio.run(self.models.download_item("whisper-small"))
        self.assertEqual(self.models.downloads["whisper-small"]["state"], "error")
        self.assertIn("下載中斷", self.models.downloads["whisper-small"]["reason"])
        self.assertEqual(part.read_bytes(), data[:120_000])
        asyncio.run(self.models.download_item("whisper-small"))
        self.assertEqual(ranges, [None, "bytes=120000-"])
        self.assertEqual((self.models.MODELS / "model.bin").read_bytes(), data)
        self.assertFalse(part.exists())
        self.assertNotIn("whisper-small", self.models.downloads)

    def test_last_settings_page_stops_the_download_and_curl(self):
        data, ranges, url = self.serve_download(trickle=True)
        part = self.models.MODELS / "model.bin.part"

        def children():
            return subprocess.run(["pgrep", "-f", url], capture_output=True, text=True).stdout.split()

        async def page():
            incoming = asyncio.Queue()

            async def send(_message):
                pass

            await incoming.put({"type": "websocket.connect"})
            scope = {"type": "websocket", "path": "/holodex/models", "query_string": b""}
            return incoming, asyncio.create_task(self.models.handle(scope, incoming.get, send))

        async def until(check):
            for _ in range(160):
                if check():
                    return
                await asyncio.sleep(0.05)
            self.fail("timed out")

        async def run():
            first, first_done = await page()
            second, second_done = await page()
            await first.put({"type": "websocket.receive", "text": json.dumps({"download": "whisper-small"})})
            await until(lambda: part.exists() and part.stat().st_size > 0)
            self.assertEqual(len(children()), 2)
            await first.put({"type": "websocket.disconnect"})
            await first_done
            await asyncio.sleep(0.3)
            self.assertEqual(len(children()), 2)
            await second.put({"type": "websocket.disconnect"})
            await second_done
            await until(lambda: not children())
            await until(lambda: "whisper-small" not in self.models.downloads)
            kept = part.stat().st_size
            self.assertGreater(kept, 0)
            await asyncio.sleep(0.3)
            self.assertEqual(part.stat().st_size, kept)
            await self.models.download_item("whisper-small")
            self.assertEqual(ranges, [None, f"bytes={kept}-"])
            self.assertEqual((self.models.MODELS / "model.bin").read_bytes(), data)

        asyncio.run(run())

    def test_silence_is_never_a_chunk_of_its_own(self):
        def split(segments, duration):
            return [(c["start"], c["end"], c["speaker"], c["overlap"])
                    for c in self.models.split_speakers(segments, duration)]

        self.assertEqual(split([(0.1, 3, 0)], 3.0), [(0.0, 3.0, "0", None)])
        self.assertEqual(split([(0.5, 1.5, 0), (1.5, 3, 1)], 3.0),
                         [(0.0, 1.5, "0", None), (1.5, 3.0, "1", None)])
        self.assertEqual(split([(0, 1, 0), (0, 1, 1), (1.3, 3, 0)], 3.0),
                         [(0.0, 1.3, None, ["0", "1"]), (1.3, 3.0, "0", None)])

    def test_leading_silence_adds_no_subtitle_line(self):
        async def run():
            async def diarize(_audio):
                return [(0.1, 3.0, 0)]

            async def embed(_audio):
                return [1.0, 0.0]

            decoded = []

            async def recognize(_model, samples):
                decoded.append(len(samples))
                return "あ" if len(samples) < 16000 else "hello", ""

            self.models.hooks["diarize"] = diarize
            self.models.hooks["embed"] = embed
            with mock.patch.object(self.models, "recognize", recognize):
                payload = await self.models.decode_segment(
                    "sensevoice", [0.1] * 48000, True, self.models.SpeakerGallery())
            self.assertEqual(decoded, [48000])
            self.assertEqual(payload["text_raw"], "hello")

        asyncio.run(run())

    def test_cancel_closes_the_llama_request(self):
        closed = []

        class Conn:
            sock = None

            def close(self):
                closed.append(True)

        self.models.http_calls["7"] = Conn()
        self.models.cancel_job("7")
        self.assertEqual(closed, [True])
        self.assertNotIn("7", self.models.http_calls)

    def test_sha_mismatch_deletes_the_partial_download(self):
        meta = {
            "name": "bad.bin",
            "url": "https://example.invalid/bad.bin",
            "sha256": "0" * 64,
            "bytes": 4,
        }

        class Proc:
            def __init__(self, args, **_kwargs):
                Path(args[args.index("-o") + 1]).write_bytes(b"nope")
                self.returncode = 0
                self.stdin = mock.Mock()

            def poll(self):
                return 0

            def kill(self):
                pass

        with mock.patch.object(self.models.subprocess, "Popen", Proc):
            with self.assertRaises(RuntimeError):
                asyncio.run(self.models.fetch_file("whisper-small", meta, 0, 1))
        self.assertFalse((self.models.MODELS / "bad.bin.part").exists())
        self.assertFalse((self.models.MODELS / "bad.bin").exists())

    def test_whisper_model_loads_again_after_release(self):
        loads = []

        def factory(name):
            loads.append(name)
            return name

        self.models.hooks["whisper_factory"] = factory
        asyncio.run(self.models.acquire_whisper("whisper-small"))
        self.models.release_whisper("whisper-small")
        self.assertNotIn("whisper-small", self.models.whisper_models)
        asyncio.run(self.models.acquire_whisper("whisper-small"))
        self.assertEqual(loads, ["whisper-small", "whisper-small"])
        self.assertEqual(self.models.whisper_models["whisper-small"]["users"], 1)

    def test_child_guard_exits_when_the_child_exits(self):
        proc = __import__("subprocess").Popen(
            [sys.executable, "-c", self.models.CHILD_GUARD, sys.executable, "-c", "raise SystemExit(7)"],
            stdin=__import__("subprocess").PIPE,
        )
        try:
            self.assertEqual(proc.wait(timeout=5), 7)
        finally:
            if proc.poll() is None:
                proc.kill()
            if proc.stdin:
                proc.stdin.close()

    def test_cancelled_whisper_decode_does_not_overlap(self):
        import threading

        active = []
        started = threading.Event()
        release = threading.Event()

        async def decode(_model, _samples):
            active.append(1)
            self.assertEqual(len(active), 1)
            started.set()
            await asyncio.to_thread(release.wait, 2)
            active.pop()
            return "ok", "ja"

        self.models.hooks["decode_whisper"] = decode

        async def run():
            first = asyncio.create_task(self.models.recognize("whisper-small", [0.0]))
            await asyncio.to_thread(started.wait, 2)
            first.cancel()
            second = asyncio.create_task(self.models.recognize("whisper-small", [0.0]))
            await asyncio.sleep(0.05)
            self.assertEqual(active, [1])
            release.set()
            with self.assertRaises(asyncio.CancelledError):
                await first
            self.assertEqual(await second, ("ok", "ja"))

        asyncio.run(run())

    def test_overlap_uses_each_speakers_exclusive_audio(self):
        import array

        async def run():
            self.models.hooks["platform"] = {
                "system": "Darwin", "machine": "arm64", "macos": (14, 0), "whisper": True,
            }
            (self.models.MODELS / "sherpa-onnx-pyannote-segmentation-3-0").mkdir()
            (self.models.MODELS / "sherpa-onnx-pyannote-segmentation-3-0" / "model.onnx").write_bytes(b"x")
            (self.models.MODELS / "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx").write_bytes(b"x")

            async def diarize(_audio):
                return [(0.0, 1.6, 0), (1.0, 2.6, 1)]

            seen = []

            async def embed(audio):
                seen.append(float(audio[0]))
                return [1.0, 0.0] if float(audio[0]) > 0 else [0.0, 1.0]

            async def decode(_model, samples):
                return ("甲" if float(samples[0]) > 0 else "乙"), "ja"

            self.models.hooks["diarize"] = diarize
            self.models.hooks["embed"] = embed
            self.models.hooks["decode_whisper"] = decode
            gallery = self.models.SpeakerGallery()
            samples = [0.4] * 16000 + [0.0] * int(0.6 * 16000) + [-0.4] * 16000
            payload = await self.models.decode_segment("whisper-small", samples, True, gallery)
            self.assertEqual(payload["text_raw"].split("\n"), ["甲", "乙", "乙"])
            self.assertEqual(payload["speakers"], ["1", "1、2", "2"])
            self.assertTrue(any(value > 0 for value in seen))
            self.assertTrue(any(value < 0 for value in seen))

        asyncio.run(run())

    def test_translate_request_uses_chat_completions(self):
        source = extract("LOCALPY", "LOCALPY")
        self.assertIn("/v1/chat/completions", source)
        self.assertNotIn('"/completion"', source)
        self.assertIn("sys.executable", source)
        self.assertNotIn('"python3"', source)

    def install_model(self, factory):
        import types

        package = types.ModuleType("pywhispercpp")
        module = types.ModuleType("pywhispercpp.model")
        module.Model = factory
        sys.modules["pywhispercpp"] = package
        sys.modules["pywhispercpp.model"] = module
        self.addCleanup(sys.modules.pop, "pywhispercpp", None)
        self.addCleanup(sys.modules.pop, "pywhispercpp.model", None)
        self.models.hooks["platform"] = {
            "system": "Darwin", "machine": "arm64", "macos": (14, 0), "whisper": True,
        }

    def test_forced_cpu_is_labeled_cpu(self):
        seen = []

        class Model:
            def __init__(self, _path, **kwargs):
                seen.append(kwargs.get("context_params"))

        self.install_model(Model)
        with mock.patch.dict(os.environ, {"HOLODEX_WHISPER_CPU": "1"}):
            self.models.load_whisper("whisper-small")
            self.assertEqual(self.models.whisper_device_label(), "CPU（較慢）")
        self.assertEqual(seen, [{"use_gpu": False}])

    def test_unconfirmed_acceleration_is_not_labeled_metal(self):
        class Model:
            def __init__(self, _path, **kwargs):
                log = kwargs.get("redirect_whispercpp_logs_to")
                if isinstance(log, str):
                    Path(log).write_text("whisper_backend_init_gpu: failed to initialize GPU backend\n")

        self.install_model(Model)
        environ = dict(os.environ)
        environ.pop("HOLODEX_WHISPER_CPU", None)
        with mock.patch.dict(os.environ, environ, clear=True):
            self.assertEqual(self.models.whisper_device_label(), "未確認")
            self.assertNotEqual(self.models.whisper_device_label(), "Metal")
            self.models.load_whisper("whisper-small")
            self.assertEqual(self.models.whisper_device_label(), "未確認")
            self.assertNotEqual(self.models.whisper_device_label(), "Metal")

    def arm64(self):
        self.models.hooks["platform"] = {
            "system": "Darwin", "machine": "arm64", "macos": (14, 0), "whisper": True,
        }

    def place_llama(self):
        binary = self.models.MODELS / "llama" / "bin" / "llama-server"
        binary.parent.mkdir(parents=True)
        binary.write_text("llama")
        (self.models.MODELS / "Hy-MT3-1.8B-Q4_K_M.gguf").write_bytes(b"gguf")
        return binary

    def test_quarantined_llama_is_not_started(self):
        binary = self.place_llama()
        self.arm64()
        self.models.hooks["quarantine"] = {str(binary)}
        started = []

        def boom(*_args, **_kwargs):
            started.append(True)
            raise AssertionError("started")

        with mock.patch.object(self.models.subprocess, "Popen", boom):
            for _ in range(20):
                with self.assertRaises(RuntimeError) as caught:
                    asyncio.run(self.models.ensure_llama())
                self.assertIn("請重跑安裝指令", str(caught.exception))
        self.assertEqual(started, [])

    def test_quarantined_whisper_is_not_loaded(self):
        library = self.dir / "_pywhispercpp.so"
        library.write_text("whisper")
        self.arm64()
        self.models.hooks["whisper_files"] = [library]
        self.models.hooks["quarantine"] = {str(library)}
        (self.models.MODELS / "ggml-small-q5_1.bin").write_bytes(b"model")
        reason = self.models.voice_unavailable("whisper-small", False)
        self.assertIn("請重跑安裝指令", reason)
        loaded = []
        self.models.hooks["whisper_factory"] = lambda _name: loaded.append(True)
        with self.assertRaises(RuntimeError) as caught:
            asyncio.run(self.models.ensure_prepared("whisper-small"))
        self.assertIn("請重跑安裝指令", str(caught.exception))
        self.assertEqual(loaded, [])

    def test_prepare_success_failure_timeout_and_unknown_engine(self):
        self.place_llama()
        self.arm64()
        calls = []

        def ok(item):
            calls.append(item)

        self.models.hooks["prepare_exec"] = ok
        self.assertEqual(asyncio.run(self.models.prepare_item("hy-mt3")), {"ok": True})
        self.models.checks.clear()

        def bad(_item):
            calls.append("bad")
            raise RuntimeError("no")

        self.models.hooks["prepare_exec"] = bad
        failed = asyncio.run(self.models.prepare_item("hy-mt3"))
        self.assertFalse(failed["ok"])
        self.assertIn("請重跑安裝指令", failed["reason"])
        self.models.checks.clear()

        def slow(_item):
            time.sleep(0.2)

        self.models.hooks["prepare_exec"] = slow
        def timeout(_item):
            raise TimeoutError("slow")

        self.models.hooks["prepare_exec"] = timeout
        timed = asyncio.run(self.models.prepare_item("hy-mt3"))
        self.assertFalse(timed["ok"])
        unknown = asyncio.run(self.models.prepare_item("sensevoice"))
        self.assertFalse(unknown["ok"])

        running = []

        def counted(item):
            running.append(item)
            time.sleep(0.05)

        self.models.hooks["prepare_exec"] = counted
        self.models.checks.clear()

        async def twice():
            return await asyncio.gather(
                self.models.prepare_item("hy-mt3"),
                self.models.prepare_item("hy-mt3"),
            )

        results = asyncio.run(twice())
        self.assertEqual(results, [{"ok": True}, {"ok": True}])
        self.assertEqual(running, ["hy-mt3"])

    def test_models_socket_without_prepare_starts_no_check(self):
        started = []
        self.models.hooks["prepare_exec"] = lambda item: started.append(item)

        async def run():
            incoming = asyncio.Queue()
            outgoing = []

            async def send(message):
                outgoing.append(message)

            task = asyncio.create_task(self.models.handle(
                {"type": "websocket", "path": "/holodex/models", "query_string": b""},
                incoming.get,
                send,
            ))
            await incoming.put({"type": "websocket.connect"})
            await asyncio.sleep(0.05)
            await incoming.put({"type": "websocket.disconnect"})
            await task

        asyncio.run(run())
        self.assertEqual(started, [])

    def test_models_socket_replies_to_each_prepare(self):
        self.place_llama()
        self.arm64()
        self.models.hooks["prepare_exec"] = lambda _item: None

        async def run():
            incoming = asyncio.Queue()
            outgoing = []

            async def send(message):
                outgoing.append(message)

            task = asyncio.create_task(self.models.handle(
                {"type": "websocket", "path": "/holodex/models", "query_string": b""},
                incoming.get,
                send,
            ))
            await incoming.put({"type": "websocket.connect"})
            await asyncio.sleep(0.05)
            await incoming.put({"type": "websocket.receive", "text": '{"prepare":"hy-mt3"}'})
            await asyncio.sleep(0.05)
            await incoming.put({"type": "websocket.receive", "text": '{"prepare":"hy-mt3"}'})
            await asyncio.sleep(0.05)
            await incoming.put({"type": "websocket.disconnect"})
            await task
            return outgoing

        outgoing = asyncio.run(run())
        replies = []
        for message in outgoing:
            text = message.get("text")
            if not text:
                continue
            payload = json.loads(text)
            if payload.get("event") == "prepare":
                replies.append(payload)
        self.assertEqual(len(replies), 2)
        self.assertTrue(all(item.get("ok") is True and item.get("id") == "hy-mt3" for item in replies))

    def test_catalog_no_longer_downloads_llama_binaries(self):
        urls = [meta["url"] for meta in self.models.CATALOG["hy-mt3"]["files"]]
        self.assertTrue(urls)
        self.assertFalse(any("llama" in url for url in urls))
        self.assertEqual(self.models.CATALOG["hy-mt3"]["bytes"], 1348432160)

    def test_installer_keeps_old_llama_when_checksum_fails_and_replaces_when_it_matches(self):
        source = INSTALLER.split("# LLAMA_INSTALL\n", 1)[1].split("# LLAMA_INSTALL_END", 1)[0]
        work = self.dir / "install"
        (work / "models" / "llama").mkdir(parents=True)
        (work / "models" / "llama" / "old").write_text("old")
        (work / "models" / "Hy-MT3-1.8B-Q4_K_M.gguf").write_bytes(b"keep")
        archive = work / "good.tar.gz"
        payload = work / "payload"
        (payload / "bin").mkdir(parents=True)
        (payload / "bin" / "llama-server").write_text("new")
        subprocess.run(["tar", "-czf", str(archive), "-C", str(payload), "."], check=True)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        bad = work / "bad.sh"
        bad.write_text(
            "#!/bin/bash\nset -euo pipefail\n"
            "uname() { echo arm64; }\n"
            "sw_vers() { echo 14.0; }\n"
            "HOLODEX_INSTALL_LIB=1\n"
            f"curl() {{ cp '{archive}' \"${{@: -1}}\"; }}\n"
            + source
            + "\nHOLODEX_LLAMA_SHA=" + ("0" * 64) + " install_llama_runtime\n"
        )
        subprocess.run(["bash", str(bad)], cwd=work, check=True)
        self.assertEqual((work / "models" / "llama" / "old").read_text(), "old")
        good = work / "good.sh"
        good.write_text(
            "#!/bin/bash\nset -euo pipefail\n"
            "uname() { echo arm64; }\n"
            "sw_vers() { echo 14.0; }\n"
            "HOLODEX_INSTALL_LIB=1\n"
            f"curl() {{ cp '{archive}' \"${{@: -1}}\"; }}\n"
            + source
            + f"\nHOLODEX_LLAMA_SHA={digest} install_llama_runtime\n"
        )
        subprocess.run(["bash", str(good)], cwd=work, check=True)
        self.assertTrue((work / "models" / "llama" / "bin" / "llama-server").is_file())
        self.assertEqual((work / "models" / "Hy-MT3-1.8B-Q4_K_M.gguf").read_bytes(), b"keep")

    def test_installer_and_backend_do_not_strip_quarantine_or_disable_protection(self):
        text = INSTALLER + extract("LOCALPY", "LOCALPY")
        for banned in ("xattr -d", "xattr -c", "spctl", "sudo"):
            self.assertNotIn(banned, text)
        marked = self.dir / "marked.txt"
        marked.write_text("keep")
        subprocess.run(["xattr", "-w", "com.apple.quarantine", "0081;00000000;test;", str(marked)], check=True)
        self.place_llama()
        self.arm64()
        self.models.hooks["prepare_exec"] = lambda _item: None
        before = subprocess.run(["xattr", "-p", "com.apple.quarantine", str(marked)], capture_output=True, text=True)
        asyncio.run(self.models.prepare_item("hy-mt3"))
        after = subprocess.run(["xattr", "-p", "com.apple.quarantine", str(marked)], capture_output=True, text=True)
        self.assertEqual(before.stdout, after.stdout)
        self.assertTrue(self.models._quarantine_marked(marked))

    def test_failed_prepare_is_not_retried_during_later_use(self):
        self.place_llama()
        self.arm64()
        calls = []

        def bad(item):
            calls.append(item)
            raise RuntimeError("no")

        self.models.hooks["prepare_exec"] = bad
        failed = asyncio.run(self.models.prepare_item("hy-mt3"))
        self.assertFalse(failed["ok"])
        for _ in range(20):
            with self.assertRaises(RuntimeError) as caught:
                asyncio.run(self.models.ensure_llama())
            self.assertIn("請重跑安裝指令", str(caught.exception))
        self.assertEqual(calls, ["hy-mt3"])
        self.models.hooks["prepare_exec"] = lambda item: calls.append(item)
        self.assertEqual(asyncio.run(self.models.prepare_item("hy-mt3")), {"ok": True})
        self.assertEqual(calls, ["hy-mt3", "hy-mt3"])

    def test_failed_whisper_prepare_is_not_retried_on_reconnect(self):
        self.arm64()
        (self.models.MODELS / "ggml-small-q5_1.bin").write_bytes(b"model")
        calls = []

        def bad(item):
            calls.append(item)
            raise RuntimeError("no")

        self.models.hooks["prepare_exec"] = bad
        failed = asyncio.run(self.models.prepare_item("whisper-small"))
        self.assertFalse(failed["ok"])
        for _ in range(5):
            with self.assertRaises(RuntimeError):
                asyncio.run(self.models.ensure_prepared("whisper-small"))
        self.assertEqual(calls, ["whisper-small"])

    def test_whisper_component_files_stay_inside_site_packages(self):
        site = self.dir / ".venv" / "lib" / "python3.12" / "site-packages"
        library = site / "_pywhispercpp.cpython-312-darwin.so"
        dylib = site / "pywhispercpp" / ".dylibs" / "libwhisper.dylib"
        stray = self.dir / ".venv" / "include" / "_pywhispercpp.so"
        library.parent.mkdir(parents=True)
        dylib.parent.mkdir(parents=True)
        stray.parent.mkdir(parents=True)
        library.write_text("so")
        dylib.write_text("dylib")
        stray.write_text("stray")
        found = {path.resolve() for path in self.models.whisper_component_files()}
        self.assertIn(library.resolve(), found)
        self.assertIn(dylib.resolve(), found)
        self.assertNotIn(stray.resolve(), found)

    def test_installer_checks_components_in_the_terminal(self):
        self.assertIn("prepare_installed", INSTALLER)
        self.assertIn("component-checks.json", extract("LOCALPY", "LOCALPY"))
        self.assertNotIn("xattr -d", INSTALLER)

    def test_use_without_a_saved_check_does_not_load_components(self):
        self.place_llama()
        self.arm64()
        calls = []
        self.models.hooks["prepare_exec"] = lambda item: calls.append(item)
        for _ in range(5):
            with self.assertRaises(RuntimeError) as caught:
                asyncio.run(self.models.ensure_llama())
            self.assertIn("尚未檢查", str(caught.exception))
            self.assertIn("請重跑安裝指令", str(caught.exception))
        (self.models.MODELS / "ggml-small-q5_1.bin").write_bytes(b"model")
        with self.assertRaises(RuntimeError) as caught:
            asyncio.run(self.models.ensure_prepared("whisper-small"))
        self.assertIn("尚未檢查", str(caught.exception))
        self.assertEqual(calls, [])

    def test_saved_check_survives_restart_until_component_files_change(self):
        binary = self.place_llama()
        self.arm64()
        calls = []
        self.models.hooks["prepare_exec"] = lambda item: calls.append(item)
        self.assertEqual(asyncio.run(self.models.prepare_item("hy-mt3")), {"ok": True})
        self.assertTrue((self.dir / "component-checks.json").is_file())
        self.models.checks.clear()
        asyncio.run(self.models.ensure_prepared("hy-mt3"))
        self.assertEqual(calls, ["hy-mt3"])
        binary.write_text("changed-llama")
        self.models.checks.clear()
        with self.assertRaises(RuntimeError) as caught:
            asyncio.run(self.models.ensure_llama())
        self.assertIn("尚未檢查", str(caught.exception))
        self.assertEqual(calls, ["hy-mt3"])

    def test_failed_check_survives_restart_without_rerunning(self):
        self.place_llama()
        self.arm64()
        calls = []

        def bad(item):
            calls.append(item)
            raise RuntimeError("no")

        self.models.hooks["prepare_exec"] = bad
        failed = asyncio.run(self.models.prepare_item("hy-mt3"))
        self.assertFalse(failed["ok"])
        self.models.checks.clear()
        for _ in range(20):
            with self.assertRaises(RuntimeError) as caught:
                asyncio.run(self.models.ensure_llama())
            self.assertIn("請重跑安裝指令", str(caught.exception))
        self.assertEqual(calls, ["hy-mt3"])

    def test_voice_socket_reports_whisper_prepare_failure(self):
        self.arm64()
        (self.models.MODELS / "ggml-small-q5_1.bin").write_bytes(b"model")
        self.models.hooks["prepare_exec"] = lambda _item: (_ for _ in ()).throw(RuntimeError("no"))
        failed = asyncio.run(self.models.prepare_item("whisper-small"))
        self.assertFalse(failed["ok"])
        loaded = []
        self.models.hooks["whisper_factory"] = lambda _name: loaded.append(True)

        async def run():
            incoming = asyncio.Queue()
            outgoing = []

            async def send(message):
                outgoing.append(message)

            task = asyncio.create_task(self.models.handle(
                {"type": "websocket", "path": "/holodex/voice", "query_string": b"model=whisper-small&speakers=0"},
                incoming.get,
                send,
            ))
            await incoming.put({"type": "websocket.connect"})
            await asyncio.sleep(0.05)
            await incoming.put({"type": "websocket.disconnect"})
            await task
            return outgoing

        outgoing = asyncio.run(run())
        messages = [json.loads(item["text"]) for item in outgoing if item.get("text")]
        errors = [item.get("message", "") for item in messages if item.get("event") == "error"]
        self.assertTrue(errors)
        self.assertIn("請重跑安裝指令", errors[0])
        self.assertNotIn("本機辨識失敗", errors[0])
        self.assertEqual(loaded, [])

    def test_voice_socket_reports_unchecked_whisper_without_loading(self):
        self.arm64()
        (self.models.MODELS / "ggml-small-q5_1.bin").write_bytes(b"model")
        calls = []
        self.models.hooks["prepare_exec"] = lambda item: calls.append(item)

        async def run():
            incoming = asyncio.Queue()
            outgoing = []

            async def send(message):
                outgoing.append(message)

            task = asyncio.create_task(self.models.handle(
                {"type": "websocket", "path": "/holodex/voice", "query_string": b"model=whisper-small&speakers=0"},
                incoming.get,
                send,
            ))
            await incoming.put({"type": "websocket.connect"})
            await asyncio.sleep(0.05)
            await incoming.put({"type": "websocket.disconnect"})
            await task
            return outgoing

        outgoing = asyncio.run(run())
        messages = [json.loads(item["text"]) for item in outgoing if item.get("text")]
        errors = [item.get("message", "") for item in messages if item.get("event") == "error"]
        self.assertTrue(errors)
        self.assertIn("尚未檢查", errors[0])
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
