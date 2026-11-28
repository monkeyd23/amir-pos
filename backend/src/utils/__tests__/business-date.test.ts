import { currentBusinessDateForBranch, isStaleShift, tradingDayAt } from '../business-date';
import { dateOnly } from '../ist';

// 28-11-2026 at 19:07 IST, and at 02:00 IST (before the 4 am cutoff).
const EVENING = new Date('2026-11-28T13:37:00Z');
const SMALL_HOURS = new Date('2026-11-27T20:30:00Z');

const shift = (id: number, day: string, openedAt: string) => ({
  id,
  userId: id,
  businessDate: dateOnly(day),
  openedAt: new Date(openedAt),
});

/** Just enough of Prisma for the helper: the branch's open shifts, oldest first. */
const dbWith = (open: ReturnType<typeof shift>[]) =>
  ({
    posSession: {
      findMany: jest.fn().mockResolvedValue([...open].sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime())),
    },
  }) as any;

describe('isStaleShift', () => {
  it('calls a shift from an ended trading day stale', () => {
    expect(isStaleShift(shift(1, '2026-08-04', '2026-08-04T03:26:12Z'), EVENING)).toBe(true);
    expect(isStaleShift(shift(1, '2026-11-27', '2026-11-27T11:00:00Z'), EVENING)).toBe(true);
  });

  it("keeps today's shift, and last night's until the cutoff", () => {
    expect(isStaleShift(shift(1, '2026-11-28', '2026-11-28T05:00:00Z'), EVENING)).toBe(false);
    expect(isStaleShift(shift(1, '2026-11-27', '2026-11-27T12:00:00Z'), SMALL_HOURS)).toBe(false);
  });

  it('dates a shift with no frozen day by when it opened', () => {
    expect(isStaleShift({ businessDate: null, openedAt: new Date('2026-11-28T05:00:00Z') }, EVENING)).toBe(false);
    expect(isStaleShift({ businessDate: null, openedAt: new Date('2026-08-04T03:26:12Z') }, EVENING)).toBe(true);
  });
});

describe('currentBusinessDateForBranch', () => {
  it('ignores shifts left open from an ended day (KAN-9)', async () => {
    const db = dbWith([
      shift(18, '2026-08-04', '2026-08-04T03:26:12Z'),
      shift(19, '2026-08-04', '2026-08-04T03:26:42Z'),
      shift(116, '2026-11-28', '2026-11-28T13:01:09Z'),
    ]);
    expect(await currentBusinessDateForBranch(db, 1, EVENING)).toEqual(dateOnly('2026-11-28'));
  });

  it('falls back to the trading day when only stale shifts are open', async () => {
    const db = dbWith([shift(18, '2026-08-04', '2026-08-04T03:26:12Z')]);
    expect(await currentBusinessDateForBranch(db, 1, EVENING)).toEqual(dateOnly('2026-11-28'));
    expect(await currentBusinessDateForBranch(db, 1, SMALL_HOURS)).toEqual(tradingDayAt(SMALL_HOURS));
  });

  it("follows last night's shift through the small hours", async () => {
    const db = dbWith([shift(5, '2026-11-27', '2026-11-27T12:00:00Z')]);
    expect(await currentBusinessDateForBranch(db, 1, SMALL_HOURS)).toEqual(dateOnly('2026-11-27'));
  });
});
