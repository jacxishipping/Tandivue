export interface ParticipantStorage {
  getItem?(key: string): string | null;
  setItem?(key: string, value: string): void;
}

export function sanitizeParticipantName(raw: unknown): string;
export function randomParticipantName(): string;
export function readParticipantName(storage: ParticipantStorage | null | undefined, fallback: string): string;
export function writeParticipantName(storage: ParticipantStorage | null | undefined, raw: unknown): string;
