/**
 * Who may see an article's landing cost outside the inventory screens: the
 * Owner and the Manager, the same people who see it there. The billing roles
 * never do. The SERVER applies this before sending anything, so a cashier's
 * browser never receives a landing cost at all (KAN-23).
 */
export const LANDING_COST_ROLES: readonly string[] = ['owner', 'manager'];

export function canSeeLandingCost(role: string | null | undefined): boolean {
  return !!role && LANDING_COST_ROLES.includes(role);
}
