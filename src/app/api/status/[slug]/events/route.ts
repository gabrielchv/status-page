import { subscribe } from "@/lib/sse";
import { monitorExists } from "@/lib/status";
import { acquireStreamSlot } from "@/lib/sse-admission";
import { clientIp } from "@/lib/request-ip";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;

  // Long-lived, unauthenticated, and one Cloud Run request slot each; see
  // lib/sse-admission.ts for why an admission limit is not optional here.
  // A stream for a slug that names no monitor would never receive anything and
  // holds a slot for nothing. 404 before taking one.
  if (!(await monitorExists(slug))) {
    return new Response("Not found", { status: 404 });
  }

  const slot = acquireStreamSlot(undefined, clientIp(request));
  if (!slot) {
    return new Response("Too many open status streams; try again shortly.", {
      status: 503,
      headers: { "Retry-After": "30" },
    });
  }

  const encoder = new TextEncoder();

  // Defaults to releasing the slot alone, so a throw inside `start` before the
  // full cleanup is installed cannot leak an admission slot permanently.
  let cleanup: () => void = () => slot.release();

  const stream = new ReadableStream({
    start(controller) {
      const send = (payload: unknown) => {
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(payload)}\n\n`),
          );
        } catch {
          // stream already closed
        }
      };

      send({ type: "connected" });

      const unsubscribe = subscribe(slug, (event) => send(event));
      const heartbeat = setInterval(() => send({ type: "ping" }), 15000);

      cleanup = () => {
        unsubscribe();
        clearInterval(heartbeat);
        slot.release();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      request.signal.addEventListener("abort", () => cleanup());
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
