import { prisma } from "@/lib/prisma";
import { subscribeToItem, type LiveEvent } from "@/lib/live";

/**
 * The live feed for one auction, as Server-Sent Events.
 *
 * SSE rather than WebSockets: this traffic only ever goes one way — the
 * server tells the browser the price moved — and SSE is plain HTTP, so it
 * needs no second protocol, no upgrade handshake, and no library on either
 * end. `EventSource` in the browser even reconnects by itself, which the next
 * comment turns from a nicety into the thing that makes this work at all.
 *
 * Nothing here is private. The payload says only that a bid landed and what
 * the new price is, which is precisely what the public item page displays, so
 * the feed needs no session of its own.
 */

/**
 * How long one connection may live.
 *
 * A streaming response is still a request, and a request has a deadline — on
 * a serverless platform this is capped whatever we ask for. Rather than let
 * the platform sever the stream mid-chunk, the handler closes it tidily just
 * short of the limit and lets EventSource open a new one. A viewer sees
 * nothing; a reconnect is a sub-second gap in a stream that is idle anyway.
 */
export const maxDuration = 60;

/** Closed a little before maxDuration, so we hang up rather than get cut off. */
const LIFETIME_MS = 55_000;

/**
 * Proxies and load balancers drop connections that go quiet. An auction can
 * easily be quiet for hours, so send a comment line — SSE ignores any line
 * starting with ':' — often enough that nothing in between gets bored.
 */
const HEARTBEAT_MS = 25_000;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  // Check the auction exists before holding a connection open for a minute on
  // its behalf. A typo'd id should be a 404, not an idle socket.
  const item = await prisma.item.findUnique({
    where: { id },
    select: { id: true },
  });

  if (!item) {
    return new Response("Not found", { status: 404 });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      // Assigned below. Declared first so that `close`, which may run as soon
      // as anything fails, always has something safe to call.
      let unsubscribe: () => void = () => {};

      const close = () => {
        if (!open) return;
        open = false;

        clearInterval(heartbeat);
        clearTimeout(lifetime);
        request.signal.removeEventListener("abort", close);
        unsubscribe();

        try {
          controller.close();
        } catch {
          // Already closed by the runtime — the client went away first.
        }
      };

      const send = (chunk: string) => {
        if (!open) return;

        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          // The browser hung up between our check and this write. Give up on
          // this viewer; the others are unaffected.
          close();
        }
      };

      const heartbeat = setInterval(() => send(": keep-alive\n\n"), HEARTBEAT_MS);
      const lifetime = setTimeout(close, LIFETIME_MS);

      // The browser closing the tab, or navigating away, aborts the request.
      // This is the listener that matters most: without it the subscription
      // outlives the viewer and the hub never closes its connection.
      request.signal.addEventListener("abort", close);

      unsubscribe = subscribeToItem(id, (event: LiveEvent) => {
        // `event:` names it so the client can listen for "bid" specifically;
        // the blank line is what ends an SSE message.
        send(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      });

      // Flush something immediately. Until the first bytes arrive the browser
      // has not opened the stream, so this is what makes `onopen` fire and
      // the "Live" indicator light up.
      send(": connected\n\n");
    },

    cancel() {
      // The consumer tore the stream down. `abort` normally fires too, but
      // not on every runtime, so unsubscribing is driven from both ends.
      // Both paths are idempotent.
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      // A cached event stream would be a contradiction. `no-transform` is the
      // important half: it stops proxies buffering the body to compress it,
      // which would hold every message until the stream ended.
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      // The nginx-specific version of the same instruction.
      "X-Accel-Buffering": "no",
    },
  });
}
