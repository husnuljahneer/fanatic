// RFC 5545 calendar file for email attachments. Port of src/ics.js (same UID scheme, so an emailed
// invite and the one downloaded from the confirmation dialog are the same event), plus CANCEL support.
// Dependency-free: imported by email-dispatch and by node tests.

export type IcsEvent = {
  uid: string;
  start: string | number | Date;
  end: string | number | Date;
  title: string;
  description?: string;
  location?: string;
  url?: string;
  // Fixed per email (the outbox row's created_at) so a retried send renders byte-identical content.
  stamp?: string | number | Date;
  method?: "PUBLISH" | "CANCEL";
  sequence?: number;
};

const icsText = (value: unknown) =>
  String(value ?? "").replace(/\\/g, "\\\\").replace(/[,;]/g, "\\$&").replace(/\r\n|\r|\n/g, "\\n");

const icsDate = (value: string | number | Date) =>
  new Date(value).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");

// RFC 5545 lines must be folded at 75 octets.
function foldIcsLine(line: string) {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let current = "";
  for (const char of line) {
    if (encoder.encode(current + char).length > (parts.length ? 74 : 75)) {
      parts.push(current);
      current = char;
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.join("\r\n ");
}

export function buildIcs(event: IcsEvent) {
  const cancel = event.method === "CANCEL";
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Fanatic//Calendar//EN",
    "CALSCALE:GREGORIAN",
    `METHOD:${cancel ? "CANCEL" : "PUBLISH"}`,
    "BEGIN:VEVENT",
    `UID:${icsText(event.uid)}@fanatic`,
    `DTSTAMP:${icsDate(event.stamp ?? Date.now())}`,
    `DTSTART:${icsDate(event.start)}`,
    `DTEND:${icsDate(event.end)}`,
    `SEQUENCE:${Number.isInteger(event.sequence) ? event.sequence : cancel ? 1 : 0}`,
    cancel ? "STATUS:CANCELLED" : "STATUS:CONFIRMED",
    `SUMMARY:${icsText(event.title)}`,
    event.description && `DESCRIPTION:${icsText(event.description)}`,
    event.location && `LOCATION:${icsText(event.location)}`,
    event.url && `URL:${icsText(event.url)}`,
    !cancel && "BEGIN:VALARM",
    !cancel && "TRIGGER:-PT30M",
    !cancel && "ACTION:DISPLAY",
    !cancel && `DESCRIPTION:${icsText(event.title)}`,
    !cancel && "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].filter(Boolean).map((line) => foldIcsLine(line as string)).join("\r\n");
}

// Base64 of the UTF-8 bytes (Resend attachments take base64 content).
export function toBase64Utf8(text: string) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}
