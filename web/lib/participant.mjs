const storageKey = 'tandivue-participant-name';

export function sanitizeParticipantName(raw) {
 return String(raw ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().replace(/\s+/g, ' ').slice(0, 40);
}

export function randomParticipantName() {
 return `Participant ${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

export function readParticipantName(storage, fallback) {
 return sanitizeParticipantName(storage?.getItem?.(storageKey)) || fallback;
}

export function writeParticipantName(storage, raw) {
 const name = sanitizeParticipantName(raw);
 if (!name) return '';
 storage?.setItem?.(storageKey, name);
 return name;
}
