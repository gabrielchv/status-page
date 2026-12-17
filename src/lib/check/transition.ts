export type Transition = "none" | "down" | "recovered";

/**
 * Pure state machine for incident transitions.
 *
 * The decision is made from whether the monitor *currently has an open
 * incident*, not from the previous check's success flag.
 *
 * The two agree in the ordinary case, but they diverge exactly when an incident
 * was resolved by something other than a check — pausing a monitor resolves its
 * incident, and resuming it does not recreate one. Deciding from the previous
 * check row broke that in both directions:
 *
 *   - a monitor paused while down, then resumed while still down: the next
 *     failing check computed `false -> false = none`, so no incident ever opened;
 *   - a monitor that then recovered computed `false -> true = recovered` and
 *     reported a recovery for an incident that did not exist.
 *
 * Deciding from the open incident instead:
 *
 *   open  -> false  => "none"       (already down, complaint is still open)
 *   open  -> true   => "recovered"  (back up -> close it)
 *   shut  -> true   => "none"       (healthy and nothing to close)
 *   shut  -> false  => "down"       (failing with nothing open -> open one)
 */
export function incidentTransition(
  openIncident: boolean,
  nextSuccess: boolean,
): Transition {
  if (nextSuccess) {
    return openIncident ? "recovered" : "none";
  }
  return openIncident ? "none" : "down";
}
