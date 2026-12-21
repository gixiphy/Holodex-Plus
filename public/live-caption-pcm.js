// LiveCaption accepts mono 16 kHz signed PCM in binary WebSocket messages.
class PcmProcessor extends AudioWorkletProcessor {
  buffer = new Int16Array(1024);
  offset = 0;
  silence = new Float32Array(128);

  process(inputs) {
    // A paused player may have no channels. Silence lets LiveCaption finish the last sentence.
    const samples = inputs[0][0] ?? this.silence;
    for (const sample of samples) {
      this.buffer[this.offset++] = Math.max(-32768, Math.min(32767, sample * 32768));
      if (this.offset === this.buffer.length) {
        this.port.postMessage(this.buffer);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("live-caption-pcm", PcmProcessor);
