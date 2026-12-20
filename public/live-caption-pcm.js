// LiveCaption accepts mono 16 kHz signed PCM in binary WebSocket messages.
class PcmProcessor extends AudioWorkletProcessor {
  buffer = new Int16Array(1024);
  offset = 0;

  process(inputs) {
    const samples = inputs[0][0];
    if (!samples) return true;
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
