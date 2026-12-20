import { runtime } from "webextension-polyfill";

type CapturableVideo = HTMLVideoElement & { captureStream(): MediaStream };

export function captureVoice(
  video: HTMLVideoElement,
  onText: (text: string) => void,
  onEnd: (error?: string, setup?: boolean) => void,
  onReady: () => void,
): () => void {
  const stream = (video as CapturableVideo).captureStream();
  for (const track of stream.getVideoTracks()) track.stop();
  const [track] = stream.getAudioTracks();
  if (!track) throw new Error("No audio track");

  const audio = new AudioContext({ sampleRate: 16000 });
  let port: ReturnType<typeof runtime.connect> | undefined;
  let stopped = false;
  const end = () => onEnd();
  video.addEventListener("emptied", end);
  video.addEventListener("ended", end);
  track.onended = end;

  function stop() {
    if (stopped) return;
    stopped = true;
    video.removeEventListener("emptied", end);
    video.removeEventListener("ended", end);
    track.onended = null;
    for (const track of stream.getTracks()) track.stop();
    port?.disconnect();
    void audio.close();
  }

  async function start() {
    try {
      await audio.audioWorklet.addModule(runtime.getURL("live-caption-pcm.js"));
      if (stopped) return;
      const processor = new AudioWorkletNode(audio, "live-caption-pcm", {
        channelCount: 1,
        channelCountMode: "explicit",
        numberOfOutputs: 0,
      });
      port = runtime.connect({ name: "live-caption" });
      port.onDisconnect.addListener(() => {
        if (!stopped) onEnd("LiveCaption 連線中斷。", true);
      });
      port.onMessage.addListener(({ text, error, ready }) => {
        if (stopped) return;
        if (error) onEnd(error, true);
        else if (ready) onReady();
        else if (text) onText(text);
      });
      // Chrome extension ports use JSON, so send the PCM samples as numbers.
      processor.port.onmessage = ({ data }) => {
        if (!stopped) port?.postMessage(Array.from(data as Int16Array));
      };
      audio.createMediaStreamSource(stream).connect(processor);
    } catch {
      if (!stopped) onEnd("無法讀取播放器音訊，請確認影片正在播放。");
    }
  }
  void start();
  return stop;
}
