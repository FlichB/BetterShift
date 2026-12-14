// [fork] Minimal Microsoft Graph client for the organizer mailbox (spec 12.24): client-credentials
// token, calendar events and sendMail over fetch, no SDK. Never logs the secret or the token.
import type { OutlookConfig } from "@/lib/outlook/config";
import { GRAPH_TIME_ZONE, type Attendee, type DesiredEvent, type GraphDateTime } from "@/lib/outlook/desired";

export interface EventInput extends DesiredEvent {
  bodyHtml: string;
}

export interface GraphEvent {
  id: string;
  subject: string;
  start: GraphDateTime;
  end: GraphDateTime;
  isAllDay: boolean;
  isCancelled: boolean;
  attendees: Attendee[];
}

/**
 * [fork] SPEC 12.55: an office@ event as the cleanup scan reads it. `marked` says whether it carries
 * BETTERSHIFT_MARKER; `body` is the HTML body, used for events created before the marker existed.
 */
export interface ListedEvent {
  id: string;
  iCalUId: string | null;
  subject: string;
  start: GraphDateTime;
  isAllDay: boolean;
  isCancelled: boolean;
  isOrganizer: boolean;
  transactionId: string | null;
  attendeeCount: number;
  marked: boolean;
  body: string;
}

export interface MailInput {
  subject: string;
  html: string;
  to: string[];
  bcc: string[];
}

export interface GraphClient {
  /** [fork] True for the OUTLOOK_DRY_RUN client: its "dry-…" event ids mean nothing to the real Graph. */
  readonly isDryRun: boolean;
  createEvent(input: EventInput, transactionId: string): Promise<{ id: string; iCalUId: string | null }>;
  updateEvent(id: string, input: EventInput): Promise<void>;
  cancelEvent(id: string, comment: string): Promise<void>;
  /** Plain delete; the fallback for events without attendees, which Graph refuses to cancel. */
  deleteEvent(id: string): Promise<void>;
  /** Id of the event created with this transaction id around that time, or null (lost create response). */
  findEventByTransactionId(transactionId: string, around: Date): Promise<string | null>;
  /** null when the event no longer exists. */
  getEvent(id: string): Promise<GraphEvent | null>;
  /** [fork] SPEC 12.55: every event of the organizer's calendar overlapping [from, to), all pages. */
  listEvents(from: Date, to: Date): Promise<ListedEvent[]>;
  sendMail(mail: MailInput): Promise<void>;
}

export class GraphError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly retryAfterMs: number | null = null,
    /** [fork] Graph's error code, e.g. "ErrorInvalidIdMalformed". */
    public readonly code: string | null = null
  ) {
    super(message);
  }

  /** [fork] Graph cannot read the stored id at all (400 ErrorInvalidIdMalformed): the event is as good as gone. */
  get isInvalidId(): boolean {
    return this.status === 400 && this.code === "ErrorInvalidIdMalformed";
  }

  /** [fork] Not found or an unreadable id: either way there is no event behind it. */
  get isGone(): boolean {
    return this.isNotFound || this.isInvalidId;
  }

  get isAuth(): boolean {
    return this.status === 401 || this.status === 403;
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }
}

const GRAPH = "https://graph.microsoft.com/v1.0";
const TIMEOUT_MS = 10_000;
const TOKEN_MARGIN_MS = 60_000;
// [fork] SPEC 12.55: a throttled page of the cleanup scan is retried after Retry-After, a few times at most.
const LIST_RETRIES = 3;
const LIST_RETRY_DEFAULT_MS = 10_000;
const LIST_RETRY_MAX_MS = 60_000;
/** Graph allows at most 1825 days per calendarView request; one year per window stays well below. */
const LIST_WINDOW_MS = 365 * 86_400_000;

/**
 * [fork] SPEC 12.55: named extended property every event BetterShift creates or updates carries, so the
 * "office@ abgleichen" scan can tell its own events from anything else in office@. Invisible in Outlook.
 * The GUID is BetterShift's own property set; never change it, or existing events lose their marker.
 */
export const BETTERSHIFT_MARKER = {
  id: "String {6c1f5d1e-2b0a-4c0e-9a57-3e9b1f0b5e21} Name BetterShift",
  value: "managed",
} as const;

function eventBody(input: EventInput) {
  return {
    subject: input.subject,
    body: { contentType: "HTML", content: input.bodyHtml },
    start: input.start,
    end: input.end,
    isAllDay: input.isAllDay,
    attendees: input.attendees.map((a) => ({ emailAddress: { address: a.address, name: a.name ?? a.address }, type: "required" })),
    showAs: input.showAs,
    isReminderOn: input.reminder, // [fork] SPEC 12.52: off for the team event of a vacation
    responseRequested: false,
    allowNewTimeProposals: false,
    singleValueExtendedProperties: [{ id: BETTERSHIFT_MARKER.id, value: BETTERSHIFT_MARKER.value }], // [fork] SPEC 12.55
  };
}

type RawListedEvent = {
  id: string;
  iCalUId?: string | null;
  subject?: string | null;
  start: GraphDateTime;
  isAllDay?: boolean;
  isCancelled?: boolean;
  isOrganizer?: boolean;
  transactionId?: string | null;
  attendees?: unknown[] | null;
  body?: { content?: string | null } | null;
  singleValueExtendedProperties?: { id: string; value: string }[] | null;
};

/** [fork] SPEC 12.55: Graph returns property ids in its own spelling, so compare them case-insensitively. */
function toListedEvent(e: RawListedEvent): ListedEvent {
  const markerId = BETTERSHIFT_MARKER.id.toLowerCase();
  return {
    id: e.id,
    iCalUId: e.iCalUId ?? null,
    subject: e.subject ?? "",
    start: e.start,
    isAllDay: Boolean(e.isAllDay),
    isCancelled: Boolean(e.isCancelled),
    isOrganizer: Boolean(e.isOrganizer),
    transactionId: e.transactionId ?? null,
    attendeeCount: e.attendees?.length ?? 0,
    marked: (e.singleValueExtendedProperties ?? []).some((p) => p.id.toLowerCase() === markerId && p.value === BETTERSHIFT_MARKER.value),
    body: e.body?.content ?? "",
  };
}

function retryAfter(response: Response): number | null {
  const raw = response.headers.get("retry-after")?.trim();
  if (!raw) return null;
  const seconds = Number(raw);
  return Number.isFinite(seconds) ? seconds * 1000 : null;
}

async function failure(response: Response): Promise<GraphError> {
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const nested = data && typeof data.error === "object" && data.error ? (data.error as { code?: string; message?: string }) : null;
  const code = nested?.code ?? (typeof data?.error === "string" ? data.error : "");
  const message = nested?.message ?? (typeof data?.error_description === "string" ? data.error_description : response.statusText);
  const text = `${response.status} ${code} ${message}`.replace(/\s+/g, " ").trim().slice(0, 500);
  return new GraphError(response.status, text, retryAfter(response), code || null);
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createGraphClient(config: OutlookConfig, fetchImpl: typeof fetch = fetch, sleep: (ms: number) => Promise<void> = wait): GraphClient {
  const mailbox = `${GRAPH}/users/${encodeURIComponent(config.organizer)}`;
  let token: { value: string; expiresAt: number } | null = null;

  async function accessToken(): Promise<string> {
    if (token && token.expiresAt - TOKEN_MARGIN_MS > Date.now()) return token.value;
    const response = await fetchImpl(
      `https://login.microsoftonline.com/${encodeURIComponent(config.tenantId)}/oauth2/v2.0/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: config.clientId,
          client_secret: config.clientSecret,
          scope: "https://graph.microsoft.com/.default",
          grant_type: "client_credentials",
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }
    );
    if (!response.ok) {
      const error = await failure(response);
      // Only a rejected login (400/401/403) means the credentials are unusable; throttling and
      // AAD outages keep their own status so the worker retries instead of pausing.
      if ([400, 401, 403].includes(response.status)) throw new GraphError(401, error.message);
      throw error;
    }
    const data = (await response.json()) as { access_token: string; expires_in: number };
    token = { value: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
    return token.value;
  }

  async function call(path: string, init: { method: string; body?: unknown; headers?: Record<string, string> }) {
    // [fork] An absolute URL is a Graph @odata.nextLink.
    const response = await fetchImpl(path.startsWith(`${GRAPH}/`) ? path : `${mailbox}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${await accessToken()}`,
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...init.headers,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 401) token = null;
    if (!response.ok) throw await failure(response);
    return response;
  }

  return {
    isDryRun: false,
    async createEvent(input, transactionId) {
      const response = await call("/events", { method: "POST", body: { ...eventBody(input), transactionId } });
      const data = (await response.json()) as { id: string; iCalUId?: string };
      return { id: data.id, iCalUId: data.iCalUId ?? null };
    },
    async updateEvent(id, input) {
      await call(`/events/${encodeURIComponent(id)}`, { method: "PATCH", body: eventBody(input) });
    },
    async cancelEvent(id, comment) {
      await call(`/events/${encodeURIComponent(id)}/cancel`, { method: "POST", body: { comment } });
    },
    async deleteEvent(id) {
      await call(`/events/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
    async findEventByTransactionId(transactionId, around) {
      const day = 86_400_000;
      const from = new Date(around.getTime() - day).toISOString();
      const to = new Date(around.getTime() + 2 * day).toISOString();
      // [fork] SPEC 12.54: follow every page, or a lost create beyond the first 100 events would be marked cancelled
      // while it stays in Outlook.
      let next: string | undefined = `/calendarView?startDateTime=${encodeURIComponent(from)}&endDateTime=${encodeURIComponent(to)}&$select=id,transactionId&$top=100`;
      while (next) {
        const response = await call(next, { method: "GET" });
        const data = (await response.json()) as { value?: { id: string; transactionId?: string | null }[]; "@odata.nextLink"?: string };
        const found = data.value?.find((e) => e.transactionId === transactionId);
        if (found) return found.id;
        next = data["@odata.nextLink"];
      }
      return null;
    },
    async getEvent(id) {
      try {
        const response = await call(`/events/${encodeURIComponent(id)}?$select=subject,start,end,isAllDay,isCancelled,attendees`, {
          method: "GET",
          headers: { Prefer: `outlook.timezone="${GRAPH_TIME_ZONE}"` },
        });
        const data = (await response.json()) as Omit<GraphEvent, "attendees"> & {
          attendees: { emailAddress: { address: string; name?: string } }[];
        };
        return {
          id,
          subject: data.subject,
          start: data.start,
          end: data.end,
          isAllDay: data.isAllDay,
          isCancelled: data.isCancelled,
          attendees: data.attendees.map((a) => ({ address: a.emailAddress.address.toLowerCase(), name: a.emailAddress.name ?? null })),
        };
      } catch (error) {
        if (error instanceof GraphError && error.isGone) return null; // [fork] a malformed id heals like a deleted event
        throw error;
      }
    },
    async listEvents(from, to) {
      const select = "id,iCalUId,subject,start,isAllDay,isCancelled,isOrganizer,transactionId,attendees,body";
      const expand = `singleValueExtendedProperties($filter=id eq '${BETTERSHIFT_MARKER.id}')`;
      const result: ListedEvent[] = [];
      const seen = new Set<string>();
      // Graph refuses a calendarView range over 1825 days, so a long range is read window by window; an event that
      // spans a window border comes back twice and is kept once.
      for (let start = from.getTime(); start < to.getTime(); start += LIST_WINDOW_MS) {
        const end = Math.min(start + LIST_WINDOW_MS, to.getTime());
        let next: string | undefined =
          `/calendarView?startDateTime=${encodeURIComponent(new Date(start).toISOString())}&endDateTime=${encodeURIComponent(new Date(end).toISOString())}` +
          `&$select=${select}&$expand=${encodeURIComponent(expand)}&$top=100`;
        while (next) {
          const path: string = next;
          let response: Response | null = null;
          for (let attempt = 0; !response; attempt++) {
            try {
              response = await call(path, { method: "GET", headers: { Prefer: `outlook.timezone="${GRAPH_TIME_ZONE}"` } });
            } catch (error) {
              if (!(error instanceof GraphError && error.status === 429) || attempt >= LIST_RETRIES) throw error;
              await sleep(Math.min(error.retryAfterMs ?? LIST_RETRY_DEFAULT_MS, LIST_RETRY_MAX_MS));
            }
          }
          const data = (await response.json()) as { value?: RawListedEvent[]; "@odata.nextLink"?: string };
          for (const event of data.value ?? []) {
            if (seen.has(event.id)) continue;
            seen.add(event.id);
            result.push(toListedEvent(event));
          }
          const link = data["@odata.nextLink"];
          // Only ever follow a link back to Graph: the token must not go anywhere else.
          if (link && !link.startsWith(`${GRAPH}/`)) throw new GraphError(502, `Unexpected @odata.nextLink outside ${GRAPH}`);
          next = link;
        }
      }
      return result;
    },
    async sendMail(mail) {
      const recipients = (list: string[]) => list.map((address) => ({ emailAddress: { address } }));
      await call("/sendMail", {
        method: "POST",
        body: {
          message: {
            subject: mail.subject,
            body: { contentType: "HTML", content: mail.html },
            toRecipients: recipients(mail.to),
            bccRecipients: recipients(mail.bcc),
          },
          saveToSentItems: false,
        },
      });
    },
  };
}

/**
 * Development client (OUTLOOK_DRY_RUN=true): logs every call and keeps events in memory only.
 * After a restart getEvent finds nothing, so the next nightly verify re-creates the events.
 */
export function createDryRunClient(log: (message: string) => void = (message) => console.info(message)): GraphClient {
  const events = new Map<string, GraphEvent>();
  const transactions = new Map<string, string>(); // [fork] SPEC 12.55: event id → transaction id
  const who = (input: EventInput) => input.attendees.map((a) => a.address).join(", ") || "(no attendees)";
  return {
    isDryRun: true,
    async createEvent(input, transactionId) {
      const id = `dry-${transactionId}`;
      events.set(id, { id, subject: input.subject, start: input.start, end: input.end, isAllDay: input.isAllDay, isCancelled: false, attendees: input.attendees });
      transactions.set(id, transactionId);
      log(`[Outlook dry-run] create ${id} "${input.subject}" ${input.start.dateTime} -> ${who(input)}`);
      return { id, iCalUId: null };
    },
    async updateEvent(id, input) {
      events.set(id, { id, subject: input.subject, start: input.start, end: input.end, isAllDay: input.isAllDay, isCancelled: false, attendees: input.attendees });
      log(`[Outlook dry-run] update ${id} "${input.subject}" ${input.start.dateTime} -> ${who(input)}`);
    },
    async cancelEvent(id, comment) {
      events.delete(id);
      log(`[Outlook dry-run] cancel ${id} (${comment})`);
    },
    async deleteEvent(id) {
      events.delete(id);
      log(`[Outlook dry-run] delete ${id}`);
    },
    async findEventByTransactionId(transactionId) {
      const id = `dry-${transactionId}`;
      return events.has(id) ? id : null;
    },
    async getEvent(id) {
      return events.get(id) ?? null;
    },
    async listEvents(from, to) {
      // [fork] SPEC 12.55: what this process created and has not cancelled; empty after a restart.
      const inRange = (e: GraphEvent) => e.start.dateTime.slice(0, 19) < localDateTime(to) && e.end.dateTime.slice(0, 19) > localDateTime(from);
      const listed = [...events.values()].filter(inRange).map((e) => ({
        id: e.id,
        iCalUId: null,
        subject: e.subject,
        start: e.start,
        isAllDay: e.isAllDay,
        isCancelled: e.isCancelled,
        isOrganizer: true,
        transactionId: transactions.get(e.id) ?? null,
        attendeeCount: e.attendees.length,
        marked: true,
        body: "",
      }));
      log(`[Outlook dry-run] list ${listed.length} event(s)`);
      return listed;
    },
    async sendMail(mail) {
      log(`[Outlook dry-run] mail "${mail.subject}" to=${mail.to.join(", ")} bcc=${mail.bcc.join(", ")}`);
    },
  };
}

/** Local wall-clock "YYYY-MM-DDTHH:mm:ss" of a Date (the server runs in Europe/Vienna, like the event times). */
function localDateTime(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

/** [fork] Whether a stored event id is one the given client can use: "dry-…" ids exist only for the dry-run client. */
export function usableEventId(client: Pick<GraphClient, "isDryRun">, id: string | null): string | null {
  if (!id) return null;
  return !client.isDryRun && id.startsWith("dry-") ? null : id;
}

export function graphClientFor(config: OutlookConfig): GraphClient {
  return config.dryRun ? createDryRunClient() : createGraphClient(config);
}
