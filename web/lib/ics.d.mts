export function generateMeetingIcs(input: {
  id: string;
  title: string;
  scheduledStart: number;
  scheduledEnd?: number | null;
  link?: string;
  now?: number;
}): string;

export function formatSessionTranscriptMarkdown(input: {
  session: {
    id: string;
    meetingTitle?: string | null;
    startedAt: number;
    endedAt?: number | null;
    peakViewers?: number;
  };
  messages?: { id: string; name: string; text: string; createdAt: number }[];
}): string;

export function formatSessionTranscriptVtt(input: {
  session: {
    id: string;
    startedAt: number;
  };
  messages?: { id: string; name: string; text: string; createdAt: number }[];
}): string;
