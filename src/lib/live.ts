import { Client, type Notification } from "pg";

/**
 * Live bid updates, carried by Postgres.
 *
 * The page already knows how to render an auction. The only thing missing for
 * a live page is a way to find out that something changed, and the database
 * is the one component that every bid necessarily passes through — so it is
 * the thing that gets to announce them.
 *
 *
 * ## Why NOTIFY rather than polling
 *
 * The obvious version is a timer: every two seconds, ask the server whether
 * the price moved. That works, but it gets the costs backwards. A quiet
 * auction — which is most of them, most of the time — pays the full price of
 * a busy one, and a busy auction still shows a bid up to two seconds late.
 *
 * `NOTIFY` inverts it. Nothing is sent until a bid actually commits, and when
 * one does it arrives at once. An auction nobody is bidding on costs one idle
 * connection and no queries at all.
 *
 *
 * ## The shape of it
 *
 * Postgres delivers a NOTIFY to every connection that has run `LISTEN` on
 * that channel. That is a per-*connection* subscription, so the naive version
 * — one connection per viewer — would open a database connection for every
 * open browser tab, which is exactly the kind of thing that takes a database
 * down when an auction gets popular.
 *
 * Instead this module keeps **one** listening connection per server instance
 * and fans out in memory to however many viewers that instance is serving:
 *
 *     Postgres ──NOTIFY──> one pg Client ──> hub ──> viewer
 *                                               └──> viewer
 *                                               └──> viewer
 *
 * The hub is lazy at both ends. The connection opens when the first viewer
 * subscribes and closes when the last one leaves, so a server with nobody
 * watching an auction holds nothing open.
 *
 *
 * ## Why the unpooled URL
 *
 * `LISTEN` is a property of a session, and a pooled (PgBouncer) connection
 * hands your session to someone else between statements — so a LISTEN issued
 * through the pooler may be registered on a connection you never see again.
 * This is the one place in the app that needs a direct connection, which is
 * what DATABASE_URL_UNPOOLED is for.
 *
 * Sending is not affected: NOTIFY is just a statement, and it travels fine
 * through the pooled connection that src/lib/bids.ts already uses.
 */

/**
 * The channel both sides agree on. Exported so that src/lib/bids.ts, which
 * does the NOTIFY, cannot drift from the LISTEN here.
 */
export const BID_CHANNEL = "auction_bid";

/** The JSON a NOTIFY on BID_CHANNEL carries. Kept small on purpose. */
export type BidEvent = {
  itemId: string;
  bidId: string;
  /** The new current price, in tetri. */
  amount: number;
};

export type LiveEvent =
  | { type: "bid"; bid: BidEvent }
  /**
   * The listening connection dropped and came back. Notifications sent during
   * the gap are gone — Postgres does not replay them — so subscribers are
   * told to go and re-read rather than be left showing a stale price.
   */
  | { type: "resync" };

type Listener = (event: LiveEvent) => void;

type Hub = {
  /** itemId -> the viewers watching it on this server instance. */
  listeners: Map<string, Set<Listener>>;
  client: Client | null;
  /** In-flight connect, so concurrent subscribers don't each open one. */
  starting: Promise<void> | null;
  /** Consecutive failed connects, for backoff. */
  attempts: number;
  retryTimer: NodeJS.Timeout | null;
  /** Whether a connection has ever succeeded, which makes the next one a
   * reconnect — and a reconnect is what "resync" is for. */
  everConnected: boolean;
};

// Same reason as src/lib/prisma.ts: dev hot-reloads this module, and without
// a shared instance every edit would leak another listening connection.
const globalForLive = globalThis as unknown as { auctionLiveHub?: Hub };

const hub: Hub = (globalForLive.auctionLiveHub ??= {
  listeners: new Map(),
  client: null,
  starting: null,
  attempts: 0,
  retryTimer: null,
  everConnected: false,
});

function connectionString(): string {
  // Unpooled first, for the reason in the header. The fallback is what lets
  // the tests run against a single-URL test branch.
  const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;

  if (!url) {
    throw new Error("DATABASE_URL_UNPOOLED (or DATABASE_URL) is not set");
  }

  return url;
}

/** Hands one event to everyone watching that item. */
function deliver(itemId: string, event: LiveEvent): void {
  const watchers = hub.listeners.get(itemId);
  if (!watchers) return;

  // A copy, because a listener may unsubscribe itself while being called.
  for (const listener of [...watchers]) {
    try {
      listener(event);
    } catch (error) {
      // One viewer's broken stream must not stop the others being told.
      console.error("live: listener threw", error);
    }
  }
}

function broadcast(event: LiveEvent): void {
  for (const itemId of [...hub.listeners.keys()]) {
    deliver(itemId, event);
  }
}

function scheduleRetry(): void {
  // Nobody is watching any more, so there is nothing to reconnect for.
  if (hub.listeners.size === 0) return;
  if (hub.retryTimer) return;

  // 0.5s, 1s, 2s … capped at 30s.
  const delay = Math.min(30_000, 500 * 2 ** hub.attempts);
  hub.attempts += 1;

  hub.retryTimer = setTimeout(() => {
    hub.retryTimer = null;
    void ensureListening();
  }, delay);

  // Don't hold the process open just to retry a connection.
  hub.retryTimer.unref?.();
}

/**
 * Drops a connection we are finished with and arranges a replacement.
 *
 * Takes the client it is retiring and ignores the call if that is not the
 * current one — `error` and `end` can both fire for the same socket, and
 * without this the second would tear down a connection that had already been
 * re-established.
 */
function retire(client: Client): void {
  if (hub.client !== client) return;

  hub.client = null;
  void client.end().catch(() => {});
  scheduleRetry();
}

async function ensureListening(): Promise<void> {
  if (hub.client) return;
  if (hub.starting) return hub.starting;

  const attempt = async () => {
    const client = new Client({ connectionString: connectionString() });

    client.on("notification", (message: Notification) => {
      if (message.channel !== BID_CHANNEL || !message.payload) return;

      let bid: BidEvent;
      try {
        bid = JSON.parse(message.payload) as BidEvent;
      } catch {
        console.error("live: unreadable payload", message.payload);
        return;
      }

      deliver(bid.itemId, { type: "bid", bid });
    });

    // Without a handler, a dropped connection becomes an unhandled 'error'
    // event, which takes the whole server process down.
    client.on("error", (error) => {
      console.error("live: listening connection failed", error);
      retire(client);
    });
    client.on("end", () => retire(client));

    await client.connect();
    // Not parameterised, and it cannot be: LISTEN takes an identifier, not a
    // value. BID_CHANNEL is a constant in this file, never user input.
    await client.query(`LISTEN ${BID_CHANNEL}`);

    const isReconnect = hub.everConnected;

    hub.client = client;
    hub.attempts = 0;
    hub.everConnected = true;

    // Anything that happened while we were away was missed, so tell everyone
    // to re-read rather than trust what is on their screen.
    if (isReconnect) broadcast({ type: "resync" });
  };

  const starting = attempt().catch((error) => {
    console.error("live: could not start listening", error);
    scheduleRetry();
  });

  hub.starting = starting;

  try {
    await starting;
  } finally {
    // Only clear it if it is still ours — a retry may have replaced it.
    if (hub.starting === starting) hub.starting = null;
  }
}

/** Closes the listening connection. Called when the last viewer leaves. */
function stopListening(): void {
  if (hub.retryTimer) {
    clearTimeout(hub.retryTimer);
    hub.retryTimer = null;
  }

  const client = hub.client;
  hub.client = null;
  hub.attempts = 0;

  // This is a deliberate shutdown, not a connection that failed under us, so
  // the next connect is a cold start rather than a reconnect. Clearing this
  // is what stops a brand-new subscriber — the one whose arrival reopened the
  // connection — being handed a "resync" for a gap it was never present for.
  //
  // retire() pointedly does *not* do this: there the subscribers are still
  // watching, the gap is real, and they do need telling.
  hub.everConnected = false;

  void client?.end().catch(() => {});
}

/**
 * Watches one auction for new bids.
 *
 * Returns the unsubscribe function. Calling it is not optional — it is what
 * eventually closes the database connection, so every caller must run it when
 * its viewer goes away. Calling it twice is safe.
 */
export function subscribeToItem(itemId: string, listener: Listener): () => void {
  let watchers = hub.listeners.get(itemId);

  if (!watchers) {
    watchers = new Set();
    hub.listeners.set(itemId, watchers);
  }

  watchers.add(listener);

  // Deliberately not awaited. A viewer is subscribed the moment this returns;
  // the connection catches up behind it, and retries itself if it fails.
  void ensureListening();

  let subscribed = true;

  return () => {
    if (!subscribed) return;
    subscribed = false;

    const current = hub.listeners.get(itemId);
    if (!current) return;

    current.delete(listener);
    if (current.size === 0) hub.listeners.delete(itemId);

    // Last viewer out closes the connection.
    if (hub.listeners.size === 0) stopListening();
  };
}

/**
 * Resolves once the LISTEN is actually registered, or throws if it could not
 * be. Only the tests need this: they have to know the subscription is in
 * place before they place the bid it is supposed to catch.
 */
export async function waitUntilListening(): Promise<void> {
  await ensureListening();

  if (!hub.client) {
    throw new Error("live: could not open a listening connection");
  }
}

/** Tears the hub down. For tests, so a worker is not held open by a socket. */
export function closeLiveConnection(): void {
  stopListening();
}
