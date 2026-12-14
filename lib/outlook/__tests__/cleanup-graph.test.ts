// [fork] SPEC 12.55: listing office@ for "office@ abgleichen" – paging, throttling, marker.
import { describe, expect, it } from "vitest";
import type { OutlookConfig } from "@/lib/outlook/config";
import { BETTERSHIFT_MARKER, createDryRunClient, createGraphClient, GraphError, type EventInput } from "@/lib/outlook/graph-client";
import { GRAPH_TIME_ZONE } from "@/lib/outlook/desired";

const config: OutlookConfig = {
  tenantId: "tenant",
  clientId: "client",
  clientSecret: "secret",
  organizer: "office@firma.at",
  intervalMs: 60_000,
  dryRun: false,
  appUrl: "https://shift.firma.at",
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
const token = () => json(200, { access_token: "tok", expires_in: 3600 });

function fakeFetch(responses: Response[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error("no response queued");
    return next;
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const raw = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  iCalUId: `uid-${id}`,
  subject: `S ${id}`,
  start: { dateTime: "2026-11-07T00:00:00.0000000", timeZone: GRAPH_TIME_ZONE },
  isAllDay: true,
  isCancelled: false,
  isOrganizer: true,
  transactionId: `tx-${id}`,
  attendees: [{ emailAddress: { address: "a@firma.at" } }],
  body: { contentType: "html", content: "<p>x</p>" },
  ...extra,
});

const from = new Date(2026, 9, 22, 12, 0);
const to = new Date(2027, 8, 22, 12, 0); // under one window

describe("listEvents", () => {
  it("follows every Graph page, reads the marker and asks for local times", async () => {
    const next = "https://graph.microsoft.com/v1.0/users/office%40firma.at/calendarView?$skiptoken=abc";
    const { calls, fetchImpl } = fakeFetch([
      token(),
      json(200, {
        value: [raw("a", { singleValueExtendedProperties: [{ id: BETTERSHIFT_MARKER.id.toUpperCase(), value: BETTERSHIFT_MARKER.value }] })],
        "@odata.nextLink": next,
      }),
      json(200, { value: [raw("b", { attendees: [], transactionId: null, iCalUId: undefined })] }),
    ]);
    const events = await createGraphClient(config, fetchImpl).listEvents(from, to);
    expect(events).toEqual([
      expect.objectContaining({ id: "a", marked: true, attendeeCount: 1, transactionId: "tx-a", body: "<p>x</p>", isOrganizer: true }),
      expect.objectContaining({ id: "b", marked: false, attendeeCount: 0, transactionId: null, iCalUId: null }),
    ]);
    const first = decodeURIComponent(calls[1].url);
    expect(first).toContain("/users/office%40firma.at/calendarView?startDateTime=".replace("%40", "@"));
    expect(first).toContain("transactionId");
    expect(first).toContain(`$expand=singleValueExtendedProperties($filter=id eq '${BETTERSHIFT_MARKER.id}')`);
    expect((calls[1].init.headers as Record<string, string>).Prefer).toBe(`outlook.timezone="${GRAPH_TIME_ZONE}"`);
    expect(calls[2].url).toBe(next);
  });

  it("waits for Retry-After on 429 and gives up after a few tries", async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    const throttled = () => json(429, { error: { code: "ApplicationThrottled", message: "slow down" } }, { "Retry-After": "7" });
    const ok = fakeFetch([token(), throttled(), json(200, { value: [raw("a")] })]);
    expect(await createGraphClient(config, ok.fetchImpl, sleep).listEvents(from, to)).toHaveLength(1);
    expect(waits).toEqual([7_000]);

    const bad = fakeFetch([token(), throttled(), throttled(), throttled(), throttled()]);
    await expect(createGraphClient(config, bad.fetchImpl, sleep).listEvents(from, to)).rejects.toMatchObject({ status: 429 });
  });

  it("reads ten years in windows Graph accepts and keeps an event on a window border once", async () => {
    const tenYears = new Date(2036, 9, 22, 12, 0);
    const responses = [token(), json(200, { value: [raw("a")] }), json(200, { value: [raw("a"), raw("b")] })];
    for (let i = 0; i < 9; i++) responses.push(json(200, { value: [] }));
    const { calls, fetchImpl } = fakeFetch(responses);
    const events = await createGraphClient(config, fetchImpl).listEvents(from, tenYears);
    expect(events.map((e) => e.id)).toEqual(["a", "b"]);
    const windows = calls.slice(1).map((c) => new URL(c.url).searchParams);
    expect(windows).toHaveLength(11); // 3653 days in windows of 365
    expect(windows[0].get("startDateTime")).toBe(from.toISOString());
    expect(windows.at(-1)!.get("endDateTime")).toBe(tenYears.toISOString());
    for (let i = 0; i < windows.length; i++) {
      const start = Date.parse(windows[i].get("startDateTime")!);
      const end = Date.parse(windows[i].get("endDateTime")!);
      expect(end - start).toBeLessThanOrEqual(1825 * 86_400_000);
      if (i > 0) expect(windows[i].get("startDateTime")).toBe(windows[i - 1].get("endDateTime"));
    }
  });

  it("never follows a nextLink away from Graph", async () => {
    const { calls, fetchImpl } = fakeFetch([token(), json(200, { value: [], "@odata.nextLink": "https://evil.example/v1.0/steal" })]);
    await expect(createGraphClient(config, fetchImpl).listEvents(from, to)).rejects.toBeInstanceOf(GraphError);
    expect(calls).toHaveLength(2);
  });
});

describe("marker on writes", () => {
  const input: EventInput = {
    subject: "Dienst",
    start: { dateTime: "2026-11-07T00:00:00", timeZone: GRAPH_TIME_ZONE },
    end: { dateTime: "2026-11-08T00:00:00", timeZone: GRAPH_TIME_ZONE },
    isAllDay: true,
    showAs: "free",
    reminder: false,
    attendees: [],
    details: { time: null, partners: [] },
    bodyHtml: "<p>x</p>",
  };

  it("stamps creates and updates with the BetterShift marker", async () => {
    const { calls, fetchImpl } = fakeFetch([token(), json(201, { id: "ev1" }), new Response(null, { status: 200 })]);
    const client = createGraphClient(config, fetchImpl);
    await client.createEvent(input, "tx");
    await client.updateEvent("ev1", input);
    for (const call of calls.slice(1)) {
      expect(JSON.parse(String(call.init.body)).singleValueExtendedProperties).toEqual([{ id: BETTERSHIFT_MARKER.id, value: "managed" }]);
    }
  });

  it("lets the dry-run client list what it created", async () => {
    const client = createDryRunClient(() => {});
    const { id } = await client.createEvent(input, "tx-1");
    expect(await client.listEvents(from, to)).toEqual([expect.objectContaining({ id, marked: true, transactionId: "tx-1", isOrganizer: true })]);
    await client.cancelEvent(id, "x");
    expect(await client.listEvents(from, to)).toEqual([]);
  });
});
