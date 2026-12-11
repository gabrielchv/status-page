import { describe, expect, it } from "vitest";
import { monitorStatus, showsOpenIncident } from "./monitor-status";

describe("monitorStatus", () => {
  it("reports up after a successful check", () => {
    expect(monitorStatus({ active: true, lastCheck: { success: true } })).toBe("up");
  });

  it("reports down after a failed check", () => {
    expect(monitorStatus({ active: true, lastCheck: { success: false } })).toBe("down");
  });

  it("reports unknown before the first check", () => {
    expect(monitorStatus({ active: true, lastCheck: null })).toBe("unknown");
  });

  it("reports paused, not down, for a monitor that is switched off", () => {
    // The regression: a paused monitor kept reporting `down` from its last
    // check, so a monitor someone deliberately turned off advertised an outage
    // indefinitely.
    expect(monitorStatus({ active: false, lastCheck: { success: false } })).toBe("paused");
  });

  it("reports paused even when the last check succeeded", () => {
    // Paused describes the monitoring, not the site: the last result is stale
    // either way.
    expect(monitorStatus({ active: false, lastCheck: { success: true } })).toBe("paused");
  });

  it("reports paused before the first check", () => {
    expect(monitorStatus({ active: false, lastCheck: null })).toBe("paused");
  });
});

describe("showsOpenIncident", () => {
  it("shows an incident for an active monitor", () => {
    expect(showsOpenIncident({ active: true, openIncident: { id: "i1" } })).toBe(true);
  });

  it("shows nothing when there is no incident", () => {
    expect(showsOpenIncident({ active: true, openIncident: null })).toBe(false);
  });

  it("shows nothing for a paused monitor even if a row is still open", () => {
    // Covers monitors paused before pausing resolved their incident: the row
    // exists, but nobody is watching, so it must not read as a live disruption.
    expect(showsOpenIncident({ active: false, openIncident: { id: "i1" } })).toBe(false);
  });
});
