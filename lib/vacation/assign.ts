// [fork] SPEC 12.56: apply Ersatz + Rücktausch as forced swaps, and find already sent Outlook events they change.
import { and, eq, gt, inArray, ne } from "drizzle-orm";
import { dayOffs } from "@/lib/dayoff/schema";
import { reconcileRotation, type ReconcileEvent } from "@/lib/dayoff/service";
import { db } from "@/lib/db";
import { shiftSignups, user } from "@/lib/db/schema";
import { dayOffKey, placeKey } from "@/lib/outlook/desired";
import { rotationDuties } from "@/lib/rotation/schema";
import { rotationsOfMember, type Tx } from "@/lib/rotation/service";
import { chooseCounterInTx, forceSwapInTx, type ResolvedSwap } from "@/lib/swap/service";
import { isShiftSent, sentKeys } from "@/lib/vacation/substitute";
import type { Assignment, SentAffected } from "@/lib/vacation/types";

/**
 * Ersatz takes the overlapped Platz, the person gets one of the Ersatz's duties back.
 * The caller owns the transaction and logs `cancelled` after commit.
 */
export function applyAssignments(
  tx: Tx,
  userId: string,
  assignments: Assignment[],
  actorId: string,
  now: Date
): { events: ReconcileEvent[]; cancelled: ResolvedSwap[] } {
  const cancelled: ResolvedSwap[] = [];
  for (const a of assignments) {
    const forced = forceSwapInTx(tx, { shiftId: a.shiftId, absentUserId: userId, substituteUserId: a.substituteId, note: null }, actorId, now);
    cancelled.push(...forced.cancelled);
    cancelled.push(...chooseCounterInTx(tx, forced.swap.id, a.counterShiftId, actorId, now).cancelled);
  }
  const events: ReconcileEvent[] = [];
  for (const r of rotationsOfMember(tx, userId)) events.push(...reconcileRotation(tx, r.id, now).events);
  return { events, cancelled };
}

class Rollback extends Error {}

/** Runs fn inside a transaction that is always rolled back; returns fn's value. Synchronous like better-sqlite3. */
export function simulate<T>(fn: (tx: Tx) => T): T {
  let result: T;
  try {
    db.transaction((tx) => {
      result = fn(tx);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result!;
}

interface Snapshot {
  slots: Map<string, string>; // placeKey -> date
  dayOffs: Map<string, { userId: string; date: string | null; status: string }>;
}

function snapshot(tx: Tx, rotationIds: string[], today: string): Snapshot {
  const slots = new Map<string, string>();
  const offs = new Map<string, { userId: string; date: string | null; status: string }>();
  if (rotationIds.length === 0) return { slots, dayOffs: offs };
  const duties = tx
    .select({ shiftId: rotationDuties.shiftId, date: rotationDuties.date })
    .from(rotationDuties)
    .where(and(inArray(rotationDuties.rotationId, rotationIds), eq(rotationDuties.kind, "duty"), gt(rotationDuties.date, today)))
    .all();
  const dateOf = new Map(duties.map((d) => [d.shiftId, d.date]));
  if (dateOf.size > 0) {
    const holders = tx
      .select({ shiftId: shiftSignups.shiftId, userId: shiftSignups.userId })
      .from(shiftSignups)
      .where(inArray(shiftSignups.shiftId, [...dateOf.keys()]))
      .all();
    for (const h of holders) slots.set(placeKey(h.shiftId, h.userId), dateOf.get(h.shiftId)!);
  }
  for (const d of tx.select().from(dayOffs).where(and(inArray(dayOffs.rotationId, rotationIds), ne(dayOffs.status, "dropped"))).all()) {
    offs.set(d.id, { userId: d.userId, date: d.date, status: d.status });
  }
  return { slots, dayOffs: offs };
}

/** Who already got an Outlook event that `change` would alter. Call inside simulate(); the requester is never listed. */
export function sentAffectedBy(tx: Tx, userId: string, change: (tx: Tx) => void, today: string): SentAffected[] {
  const rotationIds = rotationsOfMember(tx, userId).map((r) => r.id);
  const keys = sentKeys(tx);
  const before = snapshot(tx, rotationIds, today);
  change(tx);
  const after = snapshot(tx, rotationIds, today);

  const hits: { userId: string; kind: "duty" | "dayOff"; date: string }[] = [];
  for (const [key, date] of before.slots) {
    if (!after.slots.has(key) && keys.has(key)) hits.push({ userId: key.slice(key.indexOf(":") + 1), kind: "duty", date });
  }
  for (const [key, date] of after.slots) {
    if (before.slots.has(key)) continue;
    const shiftId = key.slice(0, key.indexOf(":"));
    if (isShiftSent(keys, shiftId)) hits.push({ userId: key.slice(key.indexOf(":") + 1), kind: "duty", date });
  }
  for (const [id, old] of before.dayOffs) {
    const now = after.dayOffs.get(id);
    const same = now && now.userId === old.userId && now.date === old.date && now.status === old.status;
    if (!same && old.date && keys.has(dayOffKey(id, old.userId))) hits.push({ userId: old.userId, kind: "dayOff", date: old.date });
  }

  const byUser = new Map<string, { kind: "duty" | "dayOff"; date: string }[]>();
  for (const h of hits) {
    if (h.userId === userId) continue;
    const items = byUser.get(h.userId) ?? [];
    if (!items.some((i) => i.kind === h.kind && i.date === h.date)) items.push({ kind: h.kind, date: h.date });
    byUser.set(h.userId, items);
  }
  if (byUser.size === 0) return [];
  const names = new Map(tx.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, [...byUser.keys()])).all().map((u) => [u.id, u.name]));
  return [...byUser]
    .map(([id, items]) => ({ userId: id, name: names.get(id) ?? id, items: items.sort((a, b) => a.date.localeCompare(b.date)) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
