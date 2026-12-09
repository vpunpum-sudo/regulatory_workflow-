/**
 * Business calendar for SLA deadlines (FR-SLA): working days, working hours and holidays.
 * Time zone is a fixed UTC offset; Thailand (UTC+7) has no daylight saving time.
 */
export interface CalendarConfig {
  utcOffsetMinutes: number;
  /** 0 = Sunday … 6 = Saturday. */
  workdays: number[];
  /** "HH:MM" local time. */
  opens: string;
  closes: string;
  /** "YYYY-MM-DD" local dates. */
  holidays?: Iterable<string>;
}

export const THAI_OFFICE_HOURS: CalendarConfig = {
  utcOffsetMinutes: 7 * 60,
  workdays: [1, 2, 3, 4, 5],
  opens: '08:30',
  closes: '16:30',
};

const DAY = 86_400_000;
const minutes = (hhmm: string) => {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) throw new Error(`bad time "${hhmm}"`);
  return (Number(m[1]) * 60 + Number(m[2])) * 60_000;
};

export class BusinessCalendar {
  private readonly offset: number;
  private readonly opens: number;
  private readonly closes: number;
  private readonly workdays: Set<number>;
  private readonly holidays: Set<string>;

  constructor(cfg: CalendarConfig) {
    this.offset = cfg.utcOffsetMinutes * 60_000;
    this.opens = minutes(cfg.opens);
    this.closes = minutes(cfg.closes);
    if (this.closes <= this.opens) throw new Error('closing time must be after opening time');
    this.workdays = new Set(cfg.workdays);
    this.holidays = new Set(cfg.holidays ?? []);
  }

  withHolidays(days: Iterable<string>): BusinessCalendar {
    return new BusinessCalendar({
      utcOffsetMinutes: this.offset / 60_000,
      workdays: [...this.workdays],
      opens: fmt(this.opens),
      closes: fmt(this.closes),
      holidays: [...this.holidays, ...days],
    });
  }

  isWorkingDay(localDayStart: number): boolean {
    const d = new Date(localDayStart);
    return this.workdays.has(d.getUTCDay()) && !this.holidays.has(d.toISOString().slice(0, 10));
  }

  /** The instant when `ms` of working time has passed after `start`. */
  addWorkingTime(start: Date, ms: number): Date {
    if (ms < 0) throw new Error('duration must be >= 0');
    let local = start.getTime() + this.offset; // "local wall clock" expressed as a UTC timestamp
    let left = ms;
    for (let i = 0; i < 3_660; i++) {
      const dayStart = Math.floor(local / DAY) * DAY;
      if (this.isWorkingDay(dayStart)) {
        const from = Math.max(local, dayStart + this.opens);
        const to = dayStart + this.closes;
        if (from <= to) {
          if (left <= to - from) return new Date(from + left - this.offset);
          left -= to - from;
        }
      }
      local = dayStart + DAY;
    }
    throw new Error('no working time found within ten years');
  }
}

const fmt = (ms: number) => {
  const m = ms / 60_000;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
