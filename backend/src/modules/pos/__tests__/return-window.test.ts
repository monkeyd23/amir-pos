import {
  DEFAULT_RETURN_WINDOW_DAYS,
  normaliseReturnWindowDays,
  returnWindowClosedMessage,
  returnWindowFor,
} from '../return-window';

/**
 * KAN-5: one Settings window for refunds and exchanges, counted in IST
 * calendar days from the date printed on the bill.
 */
describe('return window', () => {
  // 01-11-2026 21:30 IST, late in the evening.
  const billedAt = new Date('2026-11-01T16:00:00Z');

  it('stays open through the last day, at any hour', () => {
    const w = returnWindowFor(billedAt, 7, new Date('2026-11-08T18:00:00Z')); // 08-11 23:30 IST
    expect(w).toEqual({ days: 7, lastDay: '2026-11-08', open: true });
  });

  it('closes the morning after the last day', () => {
    const w = returnWindowFor(billedAt, 7, new Date('2026-11-08T19:00:00Z')); // 09-11 00:30 IST
    expect(w.open).toBe(false);
  });

  it('counts from the IST date on the bill, not the UTC one', () => {
    // 02-11 01:00 IST is still 01-11 in UTC; the bill says 02-11.
    const w = returnWindowFor(new Date('2026-11-01T19:30:00Z'), 7);
    expect(w.lastDay).toBe('2026-11-09');
  });

  it('a 0-day window means same day only', () => {
    expect(returnWindowFor(billedAt, 0, new Date('2026-11-01T18:00:00Z')).open).toBe(true);
    expect(returnWindowFor(billedAt, 0, new Date('2026-11-01T18:31:00Z')).open).toBe(false);
  });

  it('honours a long window across a month end', () => {
    const w = returnWindowFor(billedAt, 60, new Date('2026-12-31T06:00:00Z'));
    expect(w).toEqual({ days: 60, lastDay: '2026-12-31', open: true });
  });

  it('falls back to the default on an unusable stored value', () => {
    expect(normaliseReturnWindowDays(7)).toBe(7);
    expect(normaliseReturnWindowDays('7')).toBe(7);
    expect(normaliseReturnWindowDays(null)).toBe(DEFAULT_RETURN_WINDOW_DAYS);
    expect(normaliseReturnWindowDays(-1)).toBe(DEFAULT_RETURN_WINDOW_DAYS);
    expect(normaliseReturnWindowDays(2.5)).toBe(DEFAULT_RETURN_WINDOW_DAYS);
    expect(normaliseReturnWindowDays(1000)).toBe(DEFAULT_RETURN_WINDOW_DAYS);
  });

  it('tells the cashier when it closed', () => {
    const w = returnWindowFor(billedAt, 7);
    expect(returnWindowClosedMessage('exchange', 'W0046', w)).toBe(
      'The 7-day return window for W0046 closed on 08-11-2026, so it can no longer be exchanged'
    );
  });
});
