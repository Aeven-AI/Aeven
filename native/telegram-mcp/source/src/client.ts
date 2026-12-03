import { Api, TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions/index.js";
import type { Dialog } from "teleproto/tl/custom/dialog.js";
import { config, readSession } from "./config.ts";
import type { ChatKind, Entity, ResolvedChat } from "./types.ts";

let clientPromise: Promise<TelegramClient> | null = null;
let mePromise: Promise<Api.User> | null = null;

/** Lazily connects on first tool call so the server starts instantly. */
export async function getClient(): Promise<TelegramClient> {
  if (clientPromise) return clientPromise;

  clientPromise = (async () => {
    const session = readSession();
    if (!config.apiId || !config.apiHash) {
      throw new Error(
        "TELEGRAM_API_ID / TELEGRAM_API_HASH are not set. Put them in .env or run `npm run login`."
      );
    }
    if (!session) {
      throw new Error(
        `No Telegram session found (checked $TELEGRAM_SESSION and ${config.sessionFile}). Run \`npm run login\`.`
      );
    }
    const client = new TelegramClient(new StringSession(session), config.apiId, config.apiHash, {
      // A reconnect runs this many connect attempts; when they all fail the
      // sender is marked dead and nothing ever retries it, so every later call
      // answers "Cannot send requests while disconnected". Laptop sleep used to
      // exhaust the old value of 5 within seconds. ensureConnected below is the
      // real safety net; this just makes giving up much less likely.
      connectionRetries: 20,
      autoReconnect: true,
      requestRetries: 3,
    });
    // teleproto logs through console.log, which the entry points redirect to
    // stderr — stdout belongs to the JSON-RPC stream. Quiet by default because
    // it is chatty; TELEGRAM_MCP_LOG_LEVEL=info makes disconnects traceable.
    try {
      client.setLogLevel?.(config.logLevel as never);
    } catch {
      /* unknown level, or a build without setLogLevel */
    }
    await client.connect();
    if (!(await client.isUserAuthorized())) {
      throw new Error("Telegram session is invalid or expired. Run `npm run login` to re-auth.");
    }
    startHealthCheck(client);
    return client;
  })();

  try {
    return await clientPromise;
  } catch (err) {
    clientPromise = null; // let the next call retry
    throw err;
  }
}

let healthTimer: NodeJS.Timeout | null = null;

/**
 * Brings the MTProto connection back after it dropped. teleproto gives up
 * permanently once a reconnect exhausts its attempts, and the process stays
 * alive in that state, so something has to ask it to connect again.
 */
export async function ensureConnected(): Promise<void> {
  const client = await getClient();
  if (client.connected) return;
  console.error("[telegram-mcp] connection lost, reconnecting");
  await client.connect();
  if (!client.connected) {
    throw new Error("Telegram connection is down and could not be re-established.");
  }
  console.error("[telegram-mcp] reconnected");
}

/**
 * Heals the connection without waiting for a tool call, so a long-lived
 * watcher survives sleep too. Unref'd: it must never hold the process open.
 */
function startHealthCheck(client: TelegramClient): void {
  if (healthTimer || config.healthInterval <= 0) return;
  healthTimer = setInterval(() => {
    if (client.connected) return;
    console.error("[telegram-mcp] health check: disconnected, reconnecting");
    client.connect().catch((err: unknown) => {
      console.error(`[telegram-mcp] reconnect failed: ${err instanceof Error ? err.message : err}`);
    });
  }, config.healthInterval * 1000);
  healthTimer.unref();
}

export async function getMe(): Promise<Api.User> {
  if (!mePromise) {
    mePromise = (async () => (await getClient()).getMe())().catch((err: unknown) => {
      mePromise = null;
      throw err;
    });
  }
  return mePromise;
}

export async function disconnect(): Promise<void> {
  if (!clientPromise) return;
  const client = await clientPromise.catch(() => null);
  clientPromise = null;
  if (healthTimer) {
    clearInterval(healthTimer);
    healthTimer = null;
  }
  if (client) await client.disconnect().catch(() => {});
}

/* ------------------------------------------------------------------ *
 * Entity helpers
 * ------------------------------------------------------------------ */

export function entityType(entity: Entity | undefined): ChatKind {
  if (!entity) return "unknown";
  switch (entity.className) {
    case "User":
      return entity.bot ? "bot" : "user";
    case "Chat":
    case "ChatForbidden":
      return "group";
    case "Channel":
      return entity.megagroup ? "supergroup" : entity.gigagroup ? "broadcast_group" : "channel";
    default:
      return "unknown";
  }
}

/** Telegram's "marked" id: users positive, chats -id, channels -100<id>. */
export function markedId(entity: Entity | undefined): string {
  if (!entity) return "";
  const raw = entity.id.toString();
  switch (entity.className) {
    case "Chat":
    case "ChatEmpty":
    case "ChatForbidden":
      return `-${raw}`;
    case "Channel":
    case "ChannelForbidden":
      return `-100${raw}`;
    default:
      return raw;
  }
}

export function entityName(entity: Entity | undefined): string {
  if (!entity) return "Unknown";
  if (entity.className === "User") {
    const name = [entity.firstName, entity.lastName].filter(Boolean).join(" ");
    return name || entity.username || (entity.deleted ? "Deleted account" : entity.id.toString());
  }
  if (entity.className === "Chat" || entity.className === "ChatForbidden") return entity.title;
  if (entity.className === "Channel" || entity.className === "ChannelForbidden") {
    return entity.title || entity.id.toString();
  }
  return entity.id.toString();
}

export function entityUsername(entity: Entity | undefined): string | null {
  if (!entity) return null;
  if (entity.className === "User" || entity.className === "Channel") return entity.username ?? null;
  return null;
}

/* ------------------------------------------------------------------ *
 * Dialog cache + chat resolution
 * ------------------------------------------------------------------ */

interface DialogCache {
  at: number;
  /** Dialogs loaded so far, most recent first. */
  dialogs: Dialog[];
  /** Cursor over the dialogs not loaded yet; null once Telegram returned the last one. */
  cursor: AsyncIterator<Dialog> | null;
  /** The iterator that owns the cursor; it carries Telegram's dialog count after the first page. */
  source: { total?: number } | null;
}

let dialogCache: DialogCache = { at: 0, dialogs: [], cursor: null, source: null };
let dialogLoad: Promise<unknown> = Promise.resolve();
const resolveCache = new Map<string, ResolvedChat>();

/** Runs cache loads one at a time, so concurrent tool calls never advance the same cursor twice. */
function serialized<T>(run: () => Promise<T>): Promise<T> {
  const next = dialogLoad.then(run, run);
  dialogLoad = next.catch(() => undefined);
  return next;
}

/** Appends up to `count` more dialogs from the cursor; clears the cursor at the end of the list. */
async function pullDialogs(cache: DialogCache, count: number): Promise<void> {
  for (let i = 0; i < count && cache.cursor; i++) {
    const next = await cache.cursor.next();
    if (next.done) cache.cursor = null;
    else cache.dialogs.push(next.value);
  }
}

/**
 * The dialogs loaded so far: at least the `dialogLimit` most recent ones, plus any older pages a
 * lookup already walked within the cache lifetime.
 */
export async function getDialogs({ refresh = false } = {}): Promise<Dialog[]> {
  return serialized(async () => {
    const fresh = Date.now() - dialogCache.at < config.dialogTtl * 1000;
    if (!refresh && fresh && dialogCache.dialogs.length) return dialogCache.dialogs;
    const client = await getClient();
    const source = client.iterDialogs({});
    const cache: DialogCache = {
      at: Date.now(),
      dialogs: [],
      cursor: source[Symbol.asyncIterator](),
      // teleproto types `total` as protected, yet sets it from every page's `count` and reads it
      // itself to fill `getDialogs()`'s TotalList.total; reading it saves a separate count request.
      source: source as unknown as { total?: number },
    };
    await pullDialogs(cache, config.dialogLimit);
    dialogCache = cache;
    resolveCache.clear();
    return cache.dialogs;
  });
}

/** What a dialog search found, and how much of the dialog list it covered. */
export interface DialogSearch {
  matches: Dialog[];
  /** Dialogs searched. */
  searched: number;
  /** Whether the search reached the end of the dialog list. */
  complete: boolean;
  /** Telegram's dialog count, when it reported one. */
  total: number | undefined;
}

/**
 * Searches every dialog, newest first, loading older pages only while fewer than `need` match.
 * Pages loaded here stay cached for the rest of the cache lifetime.
 */
export async function findDialogs(
  match: (dialog: Dialog) => boolean,
  { need = Number.POSITIVE_INFINITY, refresh = false }: { need?: number; refresh?: boolean } = {}
): Promise<DialogSearch> {
  await getDialogs({ refresh });
  const cache = dialogCache;
  const matches: Dialog[] = [];
  let scanned = 0;
  for (;;) {
    for (; scanned < cache.dialogs.length; scanned++) {
      const dialog = cache.dialogs[scanned] as Dialog;
      if (match(dialog)) matches.push(dialog);
    }
    if (matches.length >= need || !cache.cursor) break;
    await serialized(() => pullDialogs(cache, config.dialogLimit));
    if (scanned === cache.dialogs.length && cache.cursor) break; // the cursor yielded nothing new
  }
  return { matches, searched: scanned, complete: !cache.cursor, total: cache.source?.total };
}

export function dialogTitle(dialog: Dialog): string {
  return dialog.title || dialog.name || entityName(dialog.entity as Entity | undefined);
}

const SELF_ALIASES = new Set(["me", "self", "saved", "saved messages", "избранное"]);

function usernameFrom(ref: string): string | null {
  const m = /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z0-9_]{4,})/.exec(ref);
  if (m) return m[1] as string;
  if (ref.startsWith("@")) return ref.slice(1);
  if (/^[A-Za-z0-9_]{4,32}$/.test(ref)) return ref;
  return null;
}

/**
 * Accepts an id (`-1001234567890`), a @username, a t.me link, "me",
 * or a fragment of a chat title ("Team standup").
 */
export async function resolveChat(ref: string): Promise<ResolvedChat> {
  if (ref === undefined || ref === null || String(ref).trim() === "") {
    throw new Error("`chat` is required (id, @username, t.me link, 'me', or part of the title)");
  }
  const key = String(ref).trim();
  const cached = resolveCache.get(key);
  if (cached) return cached;

  const client = await getClient();
  const entity = (await resolveUncached(client, key)) as Entity;
  const info: ResolvedChat = {
    entity,
    id: markedId(entity),
    title: entityName(entity),
    type: entityType(entity),
    username: entityUsername(entity),
  };
  resolveCache.set(key, info);
  return info;
}

async function resolveUncached(client: TelegramClient, key: string): Promise<Entity> {
  if (SELF_ALIASES.has(key.toLowerCase())) return (await client.getEntity("me")) as Entity;

  // Numeric id — look it up in the dialog cache first so teleproto has the access hash.
  if (/^-?\d+$/.test(key)) {
    const bare = key.replace(/^-100|^-/, "");
    const search = await findDialogs(
      (d) => d.id?.toString() === key || d.entity?.id.toString() === bare,
      { need: 1 }
    );
    const hit = search.matches[0];
    if (hit?.entity) return hit.entity as Entity;
    try {
      return (await client.getEntity(BigInt(key) as never)) as Entity;
    } catch (err) {
      throw new Error(
        `Chat ${key} not found among your ${search.searched} dialogs and could not be resolved directly (${
          err instanceof Error ? err.message : String(err)
        }). Try list_chats to find it.`
      );
    }
  }

  const username = usernameFrom(key);
  if (username) {
    try {
      return (await client.getEntity(username)) as Entity;
    } catch {
      /* fall through to a title search */
    }
  }

  const needle = key.toLowerCase();
  // Recent dialogs first; older pages load only when none of the loaded ones match.
  const search = await findDialogs((d) => dialogTitle(d).toLowerCase().includes(needle), { need: 1 });
  const scored = search.matches.map((d) => ({ dialog: d, title: dialogTitle(d).toLowerCase() }));

  const only = scored[0];
  if (scored.length === 1 && only?.dialog.entity) return only.dialog.entity as Entity;
  if (scored.length > 1) {
    const exact = scored.find(({ title }) => title === needle);
    if (exact?.dialog.entity) return exact.dialog.entity as Entity;
    const list = scored
      .slice(0, 10)
      .map(({ dialog }) => `  • ${dialogTitle(dialog)} (id ${dialog.id})`)
      .join("\n");
    throw new Error(`"${key}" matches ${scored.length} chats — be more specific:\n${list}`);
  }
  throw new Error(
    `No chat matching "${key}" among all ${search.searched} of your dialogs. Use list_chats to see what's available.`
  );
}

/** InputPeer for raw API calls that need one. */
export async function inputPeer(chatRef: string): Promise<Api.TypeInputPeer> {
  const client = await getClient();
  const { entity } = await resolveChat(chatRef);
  return client.getInputEntity(entity);
}

export { Api };
