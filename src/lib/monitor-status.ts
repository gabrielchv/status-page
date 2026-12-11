/**
 * The status a monitor's page reports.
 *
 * Pure, like `transition.ts` and `uptime.ts`, because it encodes a rule that is
 * easy to get subtly wrong and impossible to see in a running app without
 * waiting for the scenario.
 */
export type MonitorStatus = "up" | "down" | "unknown" | "paused";

/**
 * The public status of a monitor.
 *
 * `paused` is checked first and is not a synonym for `down`.
 *
 * A paused monitor is not being checked, so its last result describes the past
 * rather than the present. Reporting `down` meant a monitor that someone
 * deliberately switched off showed "Down" indefinitely — and, because the only
 * code that resolved an incident was a successful check, it also showed
 * "Service disruption … Ongoing" with a duration that kept counting up for days.
 */
export function monitorStatus(input: {
  active: boolean;
  lastCheck: { success: boolean } | null;
}): MonitorStatus {
  if (!input.active) return "paused";
  if (input.lastCheck === null) return "unknown";
  return input.lastCheck.success ? "up" : "down";
}

/**
 * Whether an open incident should be shown to the public.
 *
 * A paused monitor has no current incident: pausing resolves any open one, and
 * a row paused before that behaviour existed must not keep showing a disruption
 * that nobody is watching for.
 */
export function showsOpenIncident(input: {
  active: boolean;
  openIncident: unknown | null;
}): boolean {
  return input.active && input.openIncident !== null;
}
