// [fork] In-memory GraphClient for Outlook/notification tests. Queue errors in `failures`;
// each call takes the next one before doing anything.
import { GraphError, type EventInput, type GraphClient, type GraphEvent, type ListedEvent, type MailInput } from "@/lib/outlook/graph-client";

export class FakeGraph implements GraphClient {
  readonly isDryRun = false;
  events = new Map<string, GraphEvent>();
  calls: string[] = [];
  mails: MailInput[] = [];
  transactionIds: string[] = [];
  failures: Error[] = [];
  /** Comment of each successful cancel, by event id. */
  cancelComments = new Map<string, string>();
  /** [fork] SPEC 12.55: further office@ events listEvents returns besides the ones created here (foreign or older ones). */
  extraEvents: ListedEvent[] = [];
  /** The next create stores the event but its response is lost (throws afterwards). */
  loseNextCreateResponse = false;
  private txIds = new Map<string, string>();
  private deleted = new Set<string>();
  private seq = 0;

  private step(call: string): void {
    this.calls.push(call);
    const failure = this.failures.shift();
    if (failure) throw failure;
  }

  private store(id: string, input: EventInput): void {
    this.events.set(id, {
      id,
      subject: input.subject,
      start: input.start,
      end: input.end,
      isAllDay: input.isAllDay,
      isCancelled: false,
      attendees: input.attendees,
    });
  }

  async createEvent(input: EventInput, transactionId: string) {
    // Recorded before the failure queue is consulted so tests can see ids of attempts that failed.
    this.transactionIds.push(transactionId);
    this.step(`create:${input.start.dateTime}`);
    const id = `ev-${++this.seq}`;
    this.store(id, input);
    this.txIds.set(transactionId, id);
    if (this.loseNextCreateResponse) {
      this.loseNextCreateResponse = false;
      throw new Error("response lost");
    }
    return { id, iCalUId: `uid-${id}` };
  }

  async updateEvent(id: string, input: EventInput) {
    this.step(`update:${id}`);
    if (!this.events.has(id)) throw new GraphError(404, "404 ErrorItemNotFound");
    this.store(id, input);
  }

  async cancelEvent(id: string, comment: string) {
    this.step(`cancel:${id}`);
    const extra = this.extraEvents.find((e) => e.id === id && !this.deleted.has(id));
    if (extra) {
      // Graph refuses to cancel an event without attendees.
      if (extra.attendeeCount === 0) throw new GraphError(400, "400 ErrorInvalidRequest");
      this.deleted.add(id);
      this.cancelComments.set(id, comment);
      return;
    }
    const event = this.events.get(id);
    if (!event) throw new GraphError(404, "404 ErrorItemNotFound");
    this.events.set(id, { ...event, isCancelled: true });
    this.cancelComments.set(id, comment);
  }

  async deleteEvent(id: string) {
    this.step(`delete:${id}`);
    if (this.extraEvents.some((e) => e.id === id) && !this.deleted.has(id)) {
      this.deleted.add(id);
      return;
    }
    if (!this.events.delete(id)) throw new GraphError(404, "404 ErrorItemNotFound");
  }

  async findEventByTransactionId(transactionId: string) {
    this.step(`find:${transactionId}`);
    const id = this.txIds.get(transactionId);
    return id && this.events.has(id) ? id : null;
  }

  async getEvent(id: string) {
    this.step(`get:${id}`);
    return this.events.get(id) ?? null;
  }

  /** Created events still in office@ (marked, like real creates since SPEC 12.55) plus extraEvents; ignores the range. */
  async listEvents() {
    this.step("list");
    const txOf = new Map([...this.txIds].map(([tx, id]) => [id, tx]));
    const own: ListedEvent[] = [...this.events.values()]
      .filter((e) => !e.isCancelled)
      .map((e) => ({
        id: e.id,
        iCalUId: `uid-${e.id}`,
        subject: e.subject,
        start: e.start,
        isAllDay: e.isAllDay,
        isCancelled: false,
        isOrganizer: true,
        transactionId: txOf.get(e.id) ?? null,
        attendeeCount: e.attendees.length,
        marked: true,
        body: "",
      }));
    return [...own, ...this.extraEvents.filter((e) => this.events.get(e.id)?.isCancelled !== true && !this.deleted.has(e.id))];
  }

  async sendMail(mail: MailInput) {
    this.step("mail");
    this.mails.push(mail);
  }

  attendeesOf(id: string): string[] {
    return this.events.get(id)?.attendees.map((a) => a.address) ?? [];
  }
}
