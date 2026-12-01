/**
 * How much monitoring one account may create.
 *
 * Every monitor is a URL this server dials on a schedule, so the count is a
 * resource limit and not a preference: without a cap, one account can register
 * thousands of targets and make every check cycle spend its whole budget on
 * them. The number is a judgement call — fifty is far more than a person
 * watches and far less than a cycle can absorb.
 */
export const MAX_MONITORS_PER_USER = 50;

export type CreateDecision = { allowed: true } | { allowed: false; limit: number };

export function canCreateMonitor(currentCount: number): CreateDecision {
  if (currentCount >= MAX_MONITORS_PER_USER) {
    return { allowed: false, limit: MAX_MONITORS_PER_USER };
  }
  return { allowed: true };
}
