/**
 * The failure reason a status page may show to anyone.
 *
 * `/api/status/<slug>` is unauthenticated, and the incident `cause` and the last
 * check's `error` are rendered on the public page. Those fields hold whatever the
 * check runner produced, which for a network failure is Node's message —
 * `connect ECONNREFUSED 10.1.2.3:8080` — or, for a target the SSRF guard
 * refused, `host "db.internal" resolved to 10.0.0.5, which is in a private or
 * reserved range`. Both name internal hosts and addresses, and both were
 * published to every visitor.
 *
 * The rule here is that unknown text is *not* echoed: a summariser that passes
 * through anything it does not recognise would leak the next error shape too.
 * The owner still sees the raw text on the authenticated dashboard, which is
 * where it is useful.
 */

/** Categories that are safe to publish, and informative enough to act on. */
export type PublicCause =
  | "Timed out"
  | "Connection failed"
  | "TLS error"
  | "DNS failure"
  | "Target refused by policy"
  | "Unexpected status"
  | "Check failed";

/**
 * A safe summary of a raw check error. `null` in, `null` out.
 *
 * Order matters: the SSRF guard's message contains no address family cues, so it
 * is matched before the generic network patterns.
 */
export function publicCause(raw: string | null): PublicCause | null {
  if (raw === null) return null;
  const text = raw.toLowerCase();

  // The URL guard's own messages. Matching on its vocabulary rather than echoing
  // it keeps the resolved address out of the page.
  if (
    text.includes("resolved to") ||
    text.includes("private or reserved range") ||
    text.includes("deliveries to the local network are disabled") ||
    text.includes("is internal") ||
    text.includes("must not embed credentials") ||
    text.includes("must use http or https")
  ) {
    return "Target refused by policy";
  }

  if (text.includes("timeout") || text.includes("timed out")) return "Timed out";

  if (text.includes("certificate") || text.includes("tls") || text.includes("ssl")) {
    return "TLS error";
  }

  if (
    text.includes("enotfound") ||
    text.includes("eai_again") ||
    text.includes("getaddrinfo")
  ) {
    return "DNS failure";
  }

  if (
    text.includes("econnrefused") ||
    text.includes("econnreset") ||
    text.includes("etimedout") ||
    text.includes("ehostunreach") ||
    text.includes("enetunreach") ||
    text.includes("socket hang up")
  ) {
    return "Connection failed";
  }

  // An unexpected HTTP status is summarised as the class of status only when the
  // raw text is already exactly that shape, which is what the runner records.
  if (/^http \d{3}$/.test(text.trim())) return "Unexpected status";

  // Everything else — including any error text that mentions a host, an address
  // or an internal name — is reduced to a category. Never echoed.
  return "Check failed";
}

/**
 * The whole status object as the public may see it.
 *
 * Applied at the public boundary — the `GET /api/status/<slug>` route and the
 * status page — rather than inside `getStatusBySlug`, because the owner's
 * `/monitors/<id>` view reads the same function and should keep the raw error.
 */
export function publicStatus<T extends {
  lastCheck: { error: string | null } | null;
  openIncident: { cause: string | null } | null;
  recentIncidents: { cause: string | null }[];
}>(status: T): T {
  return {
    ...status,
    lastCheck:
      status.lastCheck === null
        ? null
        : { ...status.lastCheck, error: publicCause(status.lastCheck.error) },
    openIncident:
      status.openIncident === null
        ? null
        : { ...status.openIncident, cause: publicCause(status.openIncident.cause) },
    recentIncidents: status.recentIncidents.map((incident) => ({
      ...incident,
      cause: publicCause(incident.cause),
    })),
  };
}
