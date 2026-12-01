function formatIcsUtc(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function escapeIcsText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

export function generateMeetingIcs({ id, title, scheduledStart, scheduledEnd, link, now = Date.now() }) {
  const start = Number(scheduledStart);
  const end = Number.isFinite(scheduledEnd) && scheduledEnd > start ? scheduledEnd : start + 3600000;
  const description = link ? `Join Tandivue meeting: ${link}` : 'Tandivue desktop sharing meeting';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tandivue//Meetings//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${id}@tandivue`,
    `DTSTAMP:${formatIcsUtc(now)}`,
    `DTSTART:${formatIcsUtc(start)}`,
    `DTEND:${formatIcsUtc(end)}`,
    `SUMMARY:${escapeIcsText(title)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    ...(link ? [`URL:${link}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ];
  return lines.join('\r\n');
}

export function formatSessionTranscriptMarkdown({ session, messages = [] }) {
  const title = session.meetingTitle || `Session ${session.id.slice(0, 8)}`;
  const started = new Date(session.startedAt).toISOString();
  const ended = session.endedAt ? new Date(session.endedAt).toISOString() : 'Active';
  const lines = [
    `# ${title}`,
    '',
    `- **Session ID:** \`${session.id}\``,
    `- **Started:** ${started}`,
    `- **Ended:** ${ended}`,
    `- **Peak viewers:** ${session.peakViewers ?? 0}`,
    '',
    '## Chat transcript',
    '',
  ];
  if (!messages.length) {
    lines.push('_No chat messages recorded in this session._');
  } else {
    for (const msg of messages) {
      const ts = new Date(msg.createdAt).toISOString();
      lines.push(`- **${msg.name}** (${ts}): ${msg.text}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

function formatVttTime(ms) {
  const safe = Math.max(0, Math.floor(ms));
  const hrs = Math.floor(safe / 3600000);
  const mins = Math.floor((safe % 3600000) / 60000);
  const secs = Math.floor((safe % 60000) / 1000);
  const millis = safe % 1000;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

export function formatSessionTranscriptVtt({ session, messages = [] }) {
  const lines = ['WEBVTT', ''];
  const base = Number(session.startedAt) || 0;
  for (const msg of messages) {
    const startOffset = Math.max(0, (Number(msg.createdAt) || base) - base);
    const endOffset = startOffset + 5000;
    const text = String(msg.text || '').replace(/-->/g, '->');
    lines.push(`${formatVttTime(startOffset)} --> ${formatVttTime(endOffset)}`);
    lines.push(`${msg.name}: ${text}`);
    lines.push('');
  }
  return lines.join('\n');
}
