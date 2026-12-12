export const WEEKDAYS = [
  { day: 1, label: 'Mon' },
  { day: 2, label: 'Tue' },
  { day: 3, label: 'Wed' },
  { day: 4, label: 'Thu' },
  { day: 5, label: 'Fri' },
  { day: 6, label: 'Sat' },
  { day: 7, label: 'Sun' },
];

export function isValidTimezone(timezone) {
  if (typeof timezone !== 'string' || !timezone.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format();
    return true;
  } catch {
    return false;
  }
}

export function createDefaultAvailability(timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata') {
  return {
    timezone: isValidTimezone(timezone) ? modernTimezone(timezone) : 'Asia/Kolkata',
    durationMinutes: 30,
    bufferMinutes: 0,
    minNoticeMinutes: 0,
    maxPerDay: 0,
    windowDays: 14,
    blockedDates: [],
    weekly: WEEKDAYS.map(({ day }) => ({
      day,
      enabled: day <= 5,
      start: '09:00',
      end: '17:00',
    })),
  };
}

export const DURATION_OPTIONS = [15, 30, 45, 60, 90, 120];
export const BUFFER_OPTIONS = [0, 5, 10, 15, 30, 60];
export const NOTICE_OPTIONS = [
  { value: 0, label: 'No minimum' },
  { value: 60, label: '1 hour' },
  { value: 180, label: '3 hours' },
  { value: 720, label: '12 hours' },
  { value: 1440, label: '1 day' },
  { value: 2880, label: '2 days' },
];
export const WINDOW_OPTIONS = [7, 14, 30, 60];

const clampInt = (value, min, max, fallback) => {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
};

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeAvailability(value) {
  const fallback = createDefaultAvailability();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback;
  const weekly = Array.isArray(value.weekly) ? value.weekly : fallback.weekly;
  const durationMinutes = DURATION_OPTIONS.includes(Number(value.durationMinutes))
    ? Number(value.durationMinutes)
    : fallback.durationMinutes;

  return {
    // Keep a partially typed or invalid timezone as-is so the editor never snaps it back;
    // validation reports it instead.
    timezone: typeof value.timezone === 'string' ? value.timezone : fallback.timezone,
    durationMinutes,
    bufferMinutes: clampInt(value.bufferMinutes, 0, 120, 0),
    minNoticeMinutes: clampInt(value.minNoticeMinutes, 0, 20160, 0),
    maxPerDay: clampInt(value.maxPerDay, 0, 50, 0),
    windowDays: clampInt(value.windowDays, 1, 60, 14),
    blockedDates: Array.isArray(value.blockedDates)
      ? [...new Set(value.blockedDates.filter((date) => typeof date === 'string' && DATE_KEY.test(date)))].sort().slice(0, 100)
      : [],
    weekly: WEEKDAYS.map(({ day }) => {
      const saved = weekly.find((entry) => entry && typeof entry === 'object' && Number(entry.day) === day);
      return saved ? {
        day,
        enabled: Boolean(saved.enabled),
        start: typeof saved.start === 'string' ? saved.start : '09:00',
        end: typeof saved.end === 'string' ? saved.end : '17:00',
      } : fallback.weekly[day - 1];
    }),
  };
}

export function validateAvailability(value) {
  if (!isValidTimezone(value?.timezone)) return 'Choose a valid timezone for your calendar, such as Asia/Kolkata.';
  if (!DURATION_OPTIONS.includes(Number(value?.durationMinutes))) return 'Choose an appointment duration.';
  const enabledDays = Array.isArray(value.weekly) ? value.weekly.filter((day) => day && typeof day === 'object' && day.enabled) : [];
  if (enabledDays.length === 0) return 'Choose at least one day for appointments.';

  for (const day of enabledDays) {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(day.start) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(day.end) || day.start >= day.end) {
      return 'Set a valid start and end time for every available day.';
    }
  }

  return '';
}

// ICU (Chrome) still reports some legacy zone names; prefer the current IANA names.
// Both spellings are valid in Postgres, so this only affects what creators see.
const MODERN_ZONE_NAMES = { 'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Katmandu': 'Asia/Kathmandu', 'Asia/Saigon': 'Asia/Ho_Chi_Minh', 'Asia/Rangoon': 'Asia/Yangon' };
export const modernTimezone = (zone) => MODERN_ZONE_NAMES[zone] || zone;

// IANA zones for pickers. Falls back to a short list on browsers without supportedValuesOf.
export function listTimezones() {
  try {
    const zones = Intl.supportedValuesOf('timeZone');
    if (Array.isArray(zones) && zones.length) {
      const modern = [...new Set(zones.map(modernTimezone))].sort();
      return modern.includes('UTC') ? modern : ['UTC', ...modern];
    }
  } catch {
    // ignore
  }
  return ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Australia/Sydney', 'UTC'];
}

export function getBrowserTimezone() {
  try {
    return modernTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  } catch {
    return 'UTC';
  }
}

export function getCalendarDateKeys(timezone, count = 14, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const utcDay = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day));

  return Array.from({ length: count }, (_value, index) => {
    const date = new Date(utcDay + index * 86_400_000);
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
  });
}

export function formatCalendarDate(dateKey, options = {}) {
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(new Date(Date.UTC(year, month - 1, day, 12)));
}

function getZonedDateParts(timestamp, timezone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
  };
}

export function formatDateTimeInput(value, timezone) {
  const timestamp = Date.parse(value || '');
  if (!Number.isFinite(timestamp) || !isValidTimezone(timezone)) return '';
  const parts = getZonedDateParts(timestamp, timezone);
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}T${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
}

export function dateTimeInputToISOString(value, timezone) {
  const match = typeof value === 'string' && value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match || !isValidTimezone(timezone)) return '';
  const desired = match.slice(1).map(Number);
  const desiredWallClock = Date.UTC(desired[0], desired[1] - 1, desired[2], desired[3], desired[4]);
  let timestamp = desiredWallClock;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = getZonedDateParts(timestamp, timezone);
    const actualWallClock = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    const difference = desiredWallClock - actualWallClock;
    timestamp += difference;
    if (difference === 0) return new Date(timestamp).toISOString();
  }

  const actual = getZonedDateParts(timestamp, timezone);
  return actual.year === desired[0]
    && actual.month === desired[1]
    && actual.day === desired[2]
    && actual.hour === desired[3]
    && actual.minute === desired[4]
    ? new Date(timestamp).toISOString()
    : '';
}
