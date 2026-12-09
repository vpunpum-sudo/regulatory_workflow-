import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BusinessCalendar, THAI_OFFICE_HOURS } from '../../src/runtime/calendar.js';

const H = 3_600_000;
// Bangkok local time → UTC instant
const bkk = (iso: string) => new Date(`${iso}+07:00`);
const cal = new BusinessCalendar({ ...THAI_OFFICE_HOURS, holidays: ['2026-12-31', '2027-01-01'] });

test('within the same working day', () => {
  assert.deepEqual(cal.addWorkingTime(bkk('2026-12-08T09:00:00'), 2 * H), bkk('2026-12-08T11:00:00'));
});

test('spills over to the next working day at opening time', () => {
  // Tue 15:30 + 2h = 1h today (to 16:30) + 1h tomorrow from 08:30
  assert.deepEqual(cal.addWorkingTime(bkk('2026-12-08T15:30:00'), 2 * H), bkk('2026-12-09T09:30:00'));
});

test('starts before opening or after closing count from the next opening', () => {
  assert.deepEqual(cal.addWorkingTime(bkk('2026-12-08T06:00:00'), H), bkk('2026-12-08T09:30:00'));
  assert.deepEqual(cal.addWorkingTime(bkk('2026-12-08T20:00:00'), H), bkk('2026-12-09T09:30:00'));
});

test('skips weekends', () => {
  // Fri 16:00 + 1h → 30 min Friday, 30 min Monday
  assert.deepEqual(cal.addWorkingTime(bkk('2026-12-11T16:00:00'), H), bkk('2026-12-14T09:00:00'));
  assert.deepEqual(cal.addWorkingTime(bkk('2026-12-12T10:00:00'), H), bkk('2026-12-14T09:30:00'));
});

test('skips holidays (31 Dec, 1 Jan) and the weekend after', () => {
  // Wed 30 Dec 16:00 + 1h → 30 min Wed, holidays Thu-Fri, weekend, 30 min Mon 4 Jan
  assert.deepEqual(cal.addWorkingTime(bkk('2026-12-30T16:00:00'), H), bkk('2027-01-04T09:00:00'));
});

test('three working days = 24 working hours', () => {
  assert.deepEqual(cal.addWorkingTime(bkk('2026-12-07T08:30:00'), 24 * H), bkk('2026-12-09T16:30:00'));
});

test('withHolidays adds days without changing the original', () => {
  const extra = cal.withHolidays(['2026-12-09']);
  assert.deepEqual(extra.addWorkingTime(bkk('2026-12-08T16:00:00'), H), bkk('2026-12-10T09:00:00'));
  assert.deepEqual(cal.addWorkingTime(bkk('2026-12-08T16:00:00'), H), bkk('2026-12-09T09:00:00'));
});

test('rejects bad configuration', () => {
  assert.throws(() => new BusinessCalendar({ ...THAI_OFFICE_HOURS, opens: '17:00', closes: '08:00' }));
  assert.throws(() => cal.addWorkingTime(new Date(), -1));
  assert.throws(() => new BusinessCalendar({ ...THAI_OFFICE_HOURS, workdays: [] }).addWorkingTime(new Date(), H), /ten years/);
});
