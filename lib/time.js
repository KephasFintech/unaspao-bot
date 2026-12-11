/**
 * Schedule helpers using a FIXED UTC offset (e.g. Venezuela -04:00, no DST).
 * All "local" values are computed by shifting the UTC timestamp by the offset.
 */
const DAY_NAMES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

export function offsetMinutes(offset) {
    const match = /^([+-])(\d{2}):?(\d{2})$/.exec(String(offset).trim());
    if (!match) return 0;
    const sign = match[1] === '-' ? -1 : 1;
    return sign * (Number(match[2]) * 60 + Number(match[3]));
}

/** Local calendar parts of a UTC Date for the given offset. */
export function localParts(date, offset) {
    const shifted = new Date(date.getTime() + offsetMinutes(offset) * 60_000);
    return {
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth(),
        day: shifted.getUTCDate(),
        weekday: shifted.getUTCDay(),
        hour: shifted.getUTCHours(),
        minute: shifted.getUTCMinutes(),
    };
}

/** UTC Date for a local wall-clock time. */
export function fromLocal({ year, month, day, hour = 0, minute = 0 }, offset) {
    return new Date(Date.UTC(year, month, day, hour, minute) - offsetMinutes(offset) * 60_000);
}

export function formatDayLabel(parts, todayParts) {
    const isToday = parts.year === todayParts.year && parts.month === todayParts.month && parts.day === todayParts.day;
    const base = `${DAY_NAMES[parts.weekday]} ${parts.day} ${MONTHS[parts.month]}`;
    return isToday ? `Hoy · ${base}` : base;
}

export function formatTime({ hour, minute }) {
    const suffix = hour >= 12 ? 'PM' : 'AM';
    const h12 = hour % 12 === 0 ? 12 : hour % 12;
    return `${h12}:${String(minute).padStart(2, '0')} ${suffix}`;
}

/** ISO string with the configured offset, e.g. 2026-12-14T15:00:00-04:00 */
export function toOffsetIso(date, offset) {
    const p = localParts(date, offset);
    const pad = (n) => String(n).padStart(2, '0');
    const norm = /^[+-]\d{2}:\d{2}$/.test(offset) ? offset : '+00:00';
    return `${p.year}-${pad(p.month + 1)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:00${norm}`;
}

/**
 * Free start times for one local day.
 * @param {{year:number,month:number,day:number}} day
 * @param {number} durationMinutes
 * @param {{starts_at:string, ends_at:string}[]} busy
 */
export function freeSlotsForDay(day, durationMinutes, busy, schedule, now = new Date()) {
    const { utcOffset, openHour, closeHour, stepMinutes, minNoticeMinutes } = schedule;
    const close = fromLocal({ ...day, hour: closeHour }, utcOffset).getTime();
    const earliest = now.getTime() + minNoticeMinutes * 60_000;
    const ranges = busy.map((b) => [Date.parse(b.starts_at), Date.parse(b.ends_at)]);
    const duration = Math.max(15, durationMinutes || 60) * 60_000;

    const slots = [];
    for (let t = fromLocal({ ...day, hour: openHour }, utcOffset).getTime(); t + duration <= close; t += stepMinutes * 60_000) {
        if (t < earliest) continue;
        const end = t + duration;
        if (ranges.some(([s, e]) => s < end && e > t)) continue;
        slots.push(new Date(t));
    }
    return slots;
}

/** Next working days (local), starting today. */
export function upcomingWorkDays(schedule, now = new Date()) {
    const today = localParts(now, schedule.utcOffset);
    const days = [];
    for (let i = 0; days.length < schedule.daysAhead && i < 21; i += 1) {
        const date = new Date(Date.UTC(today.year, today.month, today.day + i));
        const parts = { year: date.getUTCFullYear(), month: date.getUTCMonth(), day: date.getUTCDate(), weekday: date.getUTCDay() };
        if (schedule.workDays.includes(parts.weekday)) {
            days.push({ ...parts, label: formatDayLabel(parts, today) });
        }
    }
    return days;
}
