export type AnnotationStroke = {
  id: string;
  color: string;
  points: [number, number][];
};

type SaveFilePickerWindow = Window & {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: { description?: string; accept: Record<string, string[]> }[];
  }) => Promise<{
    createWritable: () => Promise<{
      write: (data: Blob) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
};

export type CompositeRecorderOptions = {
  sourceCanvas: HTMLCanvasElement;
  getAnnotations: () => AnnotationStroke[];
  getAudioStreams: () => MediaStream[];
  mode: 'local' | 'cloud';
  gatewayOrigin?: string;
  onStatus?: (message: string, isError?: boolean) => void;
  onBlobReady?: (url: string, filename: string) => void;
  onStopped?: () => void;
};

export type ActiveCompositeRecorder = {
  stop: () => void;
  mode: 'local' | 'cloud';
  streamedToDisk: boolean;
};

const MAX_RAM_BYTES = 512 * 1024 * 1024;

function pickMimeType(hasAudio: boolean) {
  const candidates = hasAudio
    ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
    : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  return candidates.find(type => MediaRecorder.isTypeSupported(type)) || 'video/webm';
}

export async function startCompositeRecording(options: CompositeRecorderOptions): Promise<ActiveCompositeRecorder> {
  const { sourceCanvas, getAnnotations, getAudioStreams, mode, gatewayOrigin, onStatus, onBlobReady, onStopped } = options;
  if (!sourceCanvas.width || !sourceCanvas.height) {
    throw Error('Wait for the desktop stream before recording.');
  }

  const filename = `Tandivue-${new Date().toISOString().replace(/[:.]/g, '-')}.webm`;

  // Prepare local disk stream if File System Access API is available (removes 512 MiB RAM cap)
  let diskWritable: { write: (data: Blob) => Promise<void>; close: () => Promise<void> } | null = null;
  if (mode === 'local') {
    const picker = (window as SaveFilePickerWindow).showSaveFilePicker;
    if (typeof picker === 'function') {
      try {
        const handle = await picker({
          suggestedName: filename,
          types: [{ description: 'WebM Video', accept: { 'video/webm': ['.webm'] } }],
        });
        diskWritable = await handle.createWritable();
      } catch (err) {
        if ((err as DOMException)?.name === 'AbortError') {
          throw Error('Recording cancelled.');
        }
        // Fallback to in-memory Blob download
      }
    }
  }

  // Create composite offscreen canvas (desktop video + live annotations)
  const composite = document.createElement('canvas');
  composite.width = sourceCanvas.width;
  composite.height = sourceCanvas.height;
  const ctx = composite.getContext('2d');
  if (!ctx) throw Error('Could not initialize composite recording canvas.');

  let rafId = 0;
  let active = true;
  const paint = () => {
    if (!active) return;
    if (sourceCanvas.width && sourceCanvas.height) {
      if (composite.width !== sourceCanvas.width) composite.width = sourceCanvas.width;
      if (composite.height !== sourceCanvas.height) composite.height = sourceCanvas.height;
      ctx.drawImage(sourceCanvas, 0, 0);
      const strokes = getAnnotations();
      if (strokes.length) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(2, Math.min(composite.width, composite.height) * 0.004);
        for (const stroke of strokes) {
          if (stroke.points.length < 2) continue;
          ctx.strokeStyle = stroke.color;
          ctx.beginPath();
          ctx.moveTo(stroke.points[0][0] * composite.width, stroke.points[0][1] * composite.height);
          for (let i = 1; i < stroke.points.length; i++) {
            ctx.lineTo(stroke.points[i][0] * composite.width, stroke.points[i][1] * composite.height);
          }
          ctx.stroke();
        }
        ctx.restore();
      }
    }
    rafId = window.requestAnimationFrame(paint);
  };
  paint();

  // Mix active WebRTC call + system audio tracks via Web Audio API
  let audioCtx: AudioContext | null = null;
  let mixedAudioTrack: MediaStreamTrack | null = null;
  const audioStreams = getAudioStreams().filter(s => s.getAudioTracks().some(t => t.readyState === 'live'));
  if (audioStreams.length && typeof AudioContext !== 'undefined') {
    try {
      audioCtx = new AudioContext();
      const dest = audioCtx.createMediaStreamDestination();
      for (const stream of audioStreams) {
        const src = audioCtx.createMediaStreamSource(stream);
        src.connect(dest);
      }
      mixedAudioTrack = dest.stream.getAudioTracks()[0] || null;
    } catch {
      audioCtx?.close().catch(() => {});
      audioCtx = null;
      mixedAudioTrack = null;
    }
  }

  const videoStream = composite.captureStream(30);
  const tracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()];
  if (mixedAudioTrack) tracks.push(mixedAudioTrack);
  const combinedStream = new MediaStream(tracks);
  const mimeType = pickMimeType(!!mixedAudioTrack);

  // Initialize cloud recording session if mode === 'cloud'
  let cloudRecordingId = '';
  const startedAt = Date.now();
  const cloudHeaders: Record<string, string> = gatewayOrigin ? { 'X-Gateway-Origin': gatewayOrigin } : {};
  if (mode === 'cloud') {
    const startRes = await fetch('/api/recordings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...cloudHeaders },
      body: JSON.stringify({ mime: mimeType }),
    });
    const startData = await startRes.json().catch(() => ({}));
    if (!startRes.ok || !startData?.recording?.id) {
      active = false;
      window.cancelAnimationFrame(rafId);
      tracks.forEach(t => t.stop());
      audioCtx?.close().catch(() => {});
      throw Error(typeof startData?.error === 'string' ? startData.error : 'Could not start cloud recording.');
    }
    cloudRecordingId = startData.recording.id;
  }

  const recorder = new MediaRecorder(combinedStream, { mimeType });
  const ramChunks: Blob[] = [];
  let ramBytes = 0;
  let limitHit = false;
  let uploadChain = Promise.resolve();
  let uploadFailed = false;

  recorder.ondataavailable = event => {
    if (!event.data.size) return;
    if (mode === 'cloud' && cloudRecordingId) {
      const chunkBlob = event.data;
      uploadChain = uploadChain.then(async () => {
        if (uploadFailed) return;
        let failed = false;
        try {
          const res = await fetch(`/api/recordings/${encodeURIComponent(cloudRecordingId)}/chunks`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream', ...cloudHeaders },
            body: chunkBlob,
          });
          if (!res.ok) {
            failed = true;
            const errData = await res.json().catch(() => ({}));
            onStatus?.(typeof errData?.error === 'string' ? errData.error : 'Cloud recording upload failed.', true);
          }
        } catch {
          failed = true;
          onStatus?.('Cloud recording upload failed.', true);
        }
        if (failed) {
          uploadFailed = true;
          if (recorder.state !== 'inactive') recorder.stop();
        }
      });
      return;
    }
    if (diskWritable) {
      const chunkBlob = event.data;
      const writer = diskWritable;
      uploadChain = uploadChain.then(async () => {
        await writer.write(chunkBlob);
      }).catch(() => {
        onStatus?.('Could not write recording chunk to disk.', true);
        if (recorder.state !== 'inactive') recorder.stop();
      });
      return;
    }
    ramBytes += event.data.size;
    if (ramBytes > MAX_RAM_BYTES) {
      limitHit = true;
      ramChunks.length = 0;
      onStatus?.('Recording stopped at the 512 MiB browser-memory limit.', true);
      if (recorder.state !== 'inactive') recorder.stop();
      return;
    }
    ramChunks.push(event.data);
  };

  recorder.onerror = () => {
    onStatus?.('The browser could not continue recording.', true);
    if (recorder.state !== 'inactive') recorder.stop();
  };

  recorder.onstop = () => {
    active = false;
    window.cancelAnimationFrame(rafId);
    tracks.forEach(t => t.stop());
    audioCtx?.close().catch(() => {});

    void (async () => {
      try {
        await uploadChain;
        if (mode === 'cloud' && cloudRecordingId) {
          if (uploadFailed) {
            await fetch(`/api/recordings/${encodeURIComponent(cloudRecordingId)}`, {
              method: 'DELETE',
              headers: cloudHeaders,
            }).catch(() => {});
            onStatus?.('Cloud recording upload failed; the incomplete recording was discarded.', true);
            return;
          }
          const durationMs = Math.max(0, Date.now() - startedAt);
          const doneRes = await fetch(`/api/recordings/${encodeURIComponent(cloudRecordingId)}/complete`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...cloudHeaders },
            body: JSON.stringify({ durationMs }),
          });
          if (doneRes.ok) {
            onStatus?.('Cloud recording saved to Session History.');
          } else {
            onStatus?.('Cloud recording could not be finalized.', true);
          }
          return;
        }
        if (diskWritable) {
          await diskWritable.close();
          onStatus?.('Recording saved directly to disk (with annotations & call audio).');
          return;
        }
        if (limitHit) return;
        const blob = new Blob(ramChunks, { type: recorder.mimeType || 'video/webm' });
        ramChunks.length = 0;
        if (!blob.size) {
          onStatus?.('No video was captured. Reconnect and try again.', true);
          return;
        }
        const url = URL.createObjectURL(blob);
        onBlobReady?.(url, filename);
        onStatus?.('Recording ready to download (includes annotations & active call audio).');
      } finally {
        onStopped?.();
      }
    })();
  };

  recorder.start(mode === 'cloud' ? 5000 : 1000);

  return {
    mode,
    streamedToDisk: !!diskWritable,
    stop() {
      if (recorder.state !== 'inactive') recorder.stop();
    },
  };
}
