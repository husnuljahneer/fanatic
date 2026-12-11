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
    timezone: isValidTimezone(timezone) ? timezone : 'Asia/Kolkata',
    durationMinutes: 30,
    weekly: WEEKDAYS.map(({ day }) => ({
      day,
      enabled: day <= 5,
      start: '09:00',
      end: '17:00',
    })),
  };
}

export function normalizeAvailability(value) {
  const fallback = createDefaultAvailability();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback;
  const weekly = Array.isArray(value.weekly) ? value.weekly : fallback.weekly;
  const durationMinutes = [15, 30, 45, 60].includes(Number(value.durationMinutes))
    ? Number(value.durationMinutes)
    : fallback.durationMinutes;

  return {
    timezone: isValidTimezone(value.timezone) ? value.timezone : fallback.timezone,
    durationMinutes,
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
  if (!isValidTimezone(value?.timezone)) return 'Enter a valid timezone, such as Asia/Kolkata.';
  if (![15, 30, 45, 60].includes(Number(value?.durationMinutes))) return 'Choose an appointment duration.';
  const enabledDays = Array.isArray(value.weekly) ? value.weekly.filter((day) => day && typeof day === 'object' && day.enabled) : [];
  if (enabledDays.length === 0) return 'Choose at least one day for appointments.';

  for (const day of enabledDays) {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(day.start) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(day.end) || day.start >= day.end) {
      return 'Set a valid start and end time for every available day.';
    }
  }

  return '';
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
