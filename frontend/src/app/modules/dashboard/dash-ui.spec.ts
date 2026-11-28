import { DdMmYyyyPipe, whenIst } from './dash-ui';

describe('DdMmYyyyPipe', () => {
  const pipe = new DdMmYyyyPipe();

  it('prints a trading day as it is', () => {
    expect(pipe.transform('2026-11-28')).toBe('28-11-2026');
  });

  it('prints a stored DATE as its own day', () => {
    expect(pipe.transform('2026-11-28T00:00:00.000Z')).toBe('28-11-2026');
  });

  it('prints an instant as its India day, not its UTC one', () => {
    // 00:30 IST on 29-11 is still 28-11 in UTC.
    expect(pipe.transform('2026-11-28T19:00:00.000Z')).toBe('29-11-2026');
  });
});

describe('whenIst', () => {
  it('gives the time alone on the day shown', () => {
    expect(whenIst('2026-11-28T13:21:53.927Z', '2026-11-28')).toBe('6:51 pm');
  });

  it('adds the date for an earlier day', () => {
    expect(whenIst('2026-11-26T17:53:31.838Z', '2026-11-28')).toBe('26-11-2026, 11:23 pm');
  });
});
