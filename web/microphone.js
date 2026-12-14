// 单次录音独占自己的流。即使迟到的授权发生在取消后，也要停止全部音轨。
(() => {
  const limit = 3;
  const error = name => new DOMException(name, name);

  function checkTake(context, decoded, offset = 0) {
    const start = Math.round(offset * decoded.sampleRate);
    const length = Math.min(decoded.length - start, limit * decoded.sampleRate);
    if (length < decoded.sampleRate * .01) throw error('TooShort');
    const mono = context.createBuffer(1, length, decoded.sampleRate);
    const data = mono.getChannelData(0);
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      const channel = decoded.getChannelData(c);
      for (let i = 0; i < length; i++) data[i] += channel[start + i] / decoded.numberOfChannels;
    }
    let peak = 0, clipped = 0;
    for (const value of data) {
      peak = Math.max(peak, Math.abs(value));
      if (Math.abs(value) >= .99) clipped++;
    }
    if (peak < .004) throw error('SilentInput');
    if (clipped > length * .025) throw error('TooLoud');
    return mono;
  }

  async function record(context, signal, onStart, onFinish) {
    if (!window.isSecureContext) throw error('Insecure');
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw error('Unsupported');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      video: false
    });
    const release = () => stream.getTracks().forEach(track => track.stop());
    let input, timer, cancel;
    try {
      if (signal.aborted || document.hidden) throw error('AbortError');
      const microphone = stream.getAudioTracks()[0];
      if (!microphone || microphone.readyState !== 'live') throw error('NotReadableError');
      // 部分 WebKit 能写 MP4，但随后的 decodeAudioData 读不回该片段。
      const mimeType = 'audio/webm;codecs=opus';
      const options = MediaRecorder.isTypeSupported?.(mimeType) ? { mimeType } : {};
      const recorder = new MediaRecorder(stream, options);
      input = context.createMediaStreamSource(stream);
      const meter = context.createAnalyser();
      meter.fftSize = 1024;
      input.connect(meter); // 不连接扬声器，避免回授。
      const blob = await new Promise((resolve, reject) => {
        const parts = [];
        let closing = false;
        function finish(reason) {
          if (closing) return;
          closing = true;
          clearTimeout(timer);
          if (reason) reject(error(reason));
          if (recorder.state !== 'inactive') recorder.stop();
          release();
          if (!reason) onFinish();
        }
        cancel = () => finish('AbortError');
        signal.addEventListener('abort', cancel, { once: true });
        microphone.onended = () => finish('NotReadableError');
        recorder.onerror = () => reject(error('NotReadableError'));
        recorder.ondataavailable = event => {
          if (event.data.size) parts.push(event.data);
        };
        recorder.onstop = () => {
          if (!closing) reject(error('NotReadableError'));
          else if (!parts.length) reject(error('TooShort'));
          else resolve(new Blob(parts, { type: parts[0].type || recorder.mimeType }));
        };
        recorder.start();
        timer = setTimeout(finish, limit * 1000);
        onStart(meter, () => finish());
      });
      if (signal.aborted) throw error('AbortError');
      const decoded = await context.decodeAudioData(await blob.arrayBuffer());
      return checkTake(context, decoded);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      input?.disconnect();
      release();
    }
  }

  window.HarmonyMic = { record, checkTake, limit };
})();
