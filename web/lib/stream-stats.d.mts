export interface StreamStats {
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  quietMs: number | null;
}

export interface StreamMeter {
  noteFrame(frame: {bytes: number; width: number; height: number; now: number}): void;
  snapshot(now: number): StreamStats;
}

export function createStreamMeter(windowMs?: number): StreamMeter;
export function formatStreamStats(stats: StreamStats | null | undefined): string;
export function formatElapsed(ms: number): string;
