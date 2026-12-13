import { addMonths, daysInRange, monthGrid, monthOf, monthTitle, pickDay } from './calendar-month';

describe('calendar-month', () => {
  it('lays a month out in Monday-first weeks', () => {
    // December 2026 starts on a Tuesday and has 31 days.
    const weeks = monthGrid('2026-12-01');
    expect(weeks.length).toBe(5);
    expect(weeks.every((w) => w.length === 7)).toBeTrue();
    expect(weeks[0][0]).toEqual({ ymd: '2026-11-30', day: 30, inMonth: false });
    expect(weeks[0][1]).toEqual({ ymd: '2026-12-01', day: 1, inMonth: true });
    expect(weeks[4][3]).toEqual({ ymd: '2026-12-31', day: 31, inMonth: true });
    expect(weeks[4][6]).toEqual({ ymd: '2027-01-03', day: 3, inMonth: false });
  });

  it('handles February in a leap year', () => {
    const days = monthGrid('2028-02-01').flat().filter((d) => d.inMonth);
    expect(days.length).toBe(29);
  });

  it('moves between months across a year end', () => {
    expect(addMonths('2026-12-01', 1)).toBe('2027-01-01');
    expect(addMonths('2027-01-01', -1)).toBe('2026-12-01');
    expect(monthOf('2026-12-13')).toBe('2026-12-01');
    expect(monthTitle('2026-12-01')).toBe('December 2026');
  });

  it('starts, closes and restarts a range by clicks', () => {
    let r = pickDay({ from: null, to: null }, '2026-12-10');
    expect(r).toEqual({ from: '2026-12-10', to: null });
    r = pickDay(r, '2026-12-03');
    expect(r).toEqual({ from: '2026-12-03', to: '2026-12-10' });
    r = pickDay(r, '2026-12-20');
    expect(r).toEqual({ from: '2026-12-20', to: null });
    r = pickDay(r, '2026-12-20');
    expect(r).toEqual({ from: '2026-12-20', to: '2026-12-20' });
  });

  it('counts days inclusively', () => {
    expect(daysInRange('2026-12-01', '2026-12-01')).toBe(1);
    expect(daysInRange('2026-11-25', '2026-12-05')).toBe(11);
  });
});
