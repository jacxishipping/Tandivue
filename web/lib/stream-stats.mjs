export function createStreamMeter(windowMs = 1000) {
 if (!(windowMs > 0)) throw new Error('windowMs must be positive');
 const frames = [];
 let width = 0;
 let height = 0;
 let lastAt = 0;
 function trim(now) {
  const cutoff = now - windowMs;
  while (frames.length && frames[0].at < cutoff) frames.shift();
 }
 return {
  noteFrame({bytes, width: nextWidth, height: nextHeight, now}) {
   if (!Number.isFinite(now)) return;
   width = nextWidth;
   height = nextHeight;
   lastAt = now;
   frames.push({at: now, bytes: Math.max(0, bytes | 0)});
   trim(now);
  },
  snapshot(now) {
   trim(now);
   let fps = 0;
   let bitrate = 0;
   if (frames.length >= 2) {
    const span = frames[frames.length - 1].at - frames[0].at;
    if (span > 0) {
     const bytes = frames.reduce((sum, frame) => sum + frame.bytes, 0);
     fps = ((frames.length - 1) * 1000) / span;
     bitrate = (bytes * 8 * 1000) / span;
    }
   }
   return {width, height, fps, bitrate, quietMs: lastAt ? now - lastAt : null};
  }
 };
}

export function formatStreamStats(stats) {
 if (!stats?.width || !stats?.height) return 'Waiting for a decoded frame';
 const fps = stats.fps >= 10 ? String(Math.round(stats.fps)) : stats.fps.toFixed(1);
 const rate = stats.bitrate >= 1_000_000
  ? `${(stats.bitrate / 1_000_000).toFixed(1)} Mb/s`
  : `${Math.max(0, Math.round(stats.bitrate / 1000))} kb/s`;
 const stalled = stats.quietMs != null && stats.quietMs > 2000 ? ' · stalled' : '';
 return `${stats.width}×${stats.height} · ${fps} fps decoded · ${rate}${stalled}`;
}

export function formatElapsed(ms) {
 if (!Number.isFinite(ms) || ms < 0) return '0:00';
 const total = Math.floor(ms / 1000);
 const hours = Math.floor(total / 3600);
 const minutes = Math.floor((total % 3600) / 60);
 const seconds = total % 60;
 const clock = `${hours ? String(minutes).padStart(2, '0') : minutes}:${String(seconds).padStart(2, '0')}`;
 return hours ? `${hours}:${clock}` : clock;
}
