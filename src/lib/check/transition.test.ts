import { describe, expect, it } from "vitest";
import { incidentTransition } from "./transition";

describe("incidentTransition", () => {
  it("no-op on a healthy check with nothing open", () => {
    expect(incidentTransition(false, true)).toBe("none");
  });

  it("opens an incident on a failing check with nothing open", () => {
    expect(incidentTransition(false, false)).toBe("down");
  });

  it("no-op while the incident stays open and the check still fails", () => {
    expect(incidentTransition(true, false)).toBe("none");
  });

  it("recovers when the check passes and an incident is open", () => {
    expect(incidentTransition(true, true)).toBe("recovered");
  });

  it("re-opens an incident after a pause resolved it (resume while still down)", () => {
    // Pausing resolves the incident, so on resume the monitor is failing with
    // nothing open. Deriving the transition from the previous check instead
    // computed `false -> false = none` and never opened a new incident.
    expect(incidentTransition(false, false)).toBe("down");
  });

  it("does not report a recovery for an incident that does not exist", () => {
    // The mirror image: after the missed incident above, a later success must
    // not emit a `recovered` for nothing.
    expect(incidentTransition(false, true)).toBe("none");
  });
});
