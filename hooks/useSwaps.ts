"use client";

import { useMemo } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthFeatures } from "@/hooks/useAuthFeatures";
import { LIVE_REFETCH_INTERVAL } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { dayOffQueryKeys } from "@/lib/dayoff/query-keys"; // [fork]
import { rotationQueryKeys } from "@/lib/rotation/query-keys"; // [fork] SPEC 12.57
import { swapQueryKeys } from "@/lib/swap/query-keys";
import type { SlotMove } from "@/lib/swap/rules";
import type { Board, CalendarSwapState, CounterCandidatesResponse, DutiesResponse } from "@/lib/swap/types";
import { vacationIndexEntries, type DayOffIndexEntry } from "@/lib/rotation/places"; // [fork]
import { useTranslations } from "next-intl"; // [fork]

export class SwapApiError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    public readonly retryAfter: number | null = null,
    public readonly detail: unknown = null // [fork] e.g. the StaffingDetail of a belowMinimum error
  ) {
    super(code);
  }
}

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = typeof data.error === "string" ? data.error : "internal";
    throw new SwapApiError(code, response.status, typeof data.retryAfter === "number" ? data.retryAfter : null, data.detail ?? null); // [fork]
  }
  return data as T;
}

export function useSwapBoard(includeHidden: boolean) {
  return useQuery({
    queryKey: swapQueryKeys.board(includeHidden),
    queryFn: () => request<Board>(`/api/swaps${includeHidden ? "?hidden=1" : ""}`),
    refetchInterval: LIVE_REFETCH_INTERVAL,
    placeholderData: keepPreviousData,
  });
}

export function useSwapDuties(calendarId: string | undefined) {
  return useQuery({
    queryKey: swapQueryKeys.duties(calendarId ?? ""),
    queryFn: () => request<DutiesResponse>(`/api/swaps/duties?calendarId=${encodeURIComponent(calendarId!)}`),
    enabled: Boolean(calendarId),
  });
}

// [fork] Dienstfreie and Urlaube of one calendar by date, in the shape of DutyPlaceIndex.dayOffs
function dayOffsByDate(
  calendarId: string | undefined,
  rows: CalendarSwapState["dayOffs"],
  vacationRows: CalendarSwapState["vacations"],
  vacationTitle: (callName: string, timed: boolean) => string
): Map<string, DayOffIndexEntry[]> {
  const map = new Map<string, DayOffIndexEntry[]>();
  if (!calendarId) return map;
  for (const d of rows) {
    const entry = { id: d.id, calendarId, title: d.title };
    const list = map.get(d.date);
    if (list) list.push(entry);
    else map.set(d.date, [entry]);
  }
  for (const [date, entries] of vacationIndexEntries(vacationRows, calendarId, vacationTitle)) {
    const list = map.get(date);
    if (list) list.push(...entries);
    else map.set(date, entries);
  }
  return map;
}

/** Which shifts are duties and which carry an open offer; empty when auth is off. */
export function useSwapCalendarState(calendarId: string | undefined) {
  const t = useTranslations(); // [fork]
  const { isAuthEnabled } = useAuthFeatures();
  const { data } = useQuery({
    queryKey: swapQueryKeys.calendarState(calendarId ?? ""),
    queryFn: () => request<CalendarSwapState>(`/api/swaps/calendar-state?calendarId=${encodeURIComponent(calendarId!)}`),
    enabled: Boolean(calendarId) && isAuthEnabled,
    refetchInterval: LIVE_REFETCH_INTERVAL,
  });
  return useMemo(
    () => ({
      canForce: data?.canForce ?? false,
      dutyShiftIds: new Set(data?.dutyShiftIds ?? []),
      openOfferShiftIds: new Set(data?.openOfferShiftIds ?? []),
      entryTemplates: new Map(Object.entries(data?.entryTemplates ?? {})),
      openOfferKeys: new Set((data?.openOffers ?? []).map((o) => `${o.shiftId}:${o.userId}`)),
      dayOffs: dayOffsByDate(calendarId, data?.dayOffs ?? [], data?.vacations ?? [], (name, timed) => (timed ? t("vacation.absentTitle", { name }) : t("vacation.entryTitle", { name }))), // [fork]
    }),
    [data, calendarId, t] // [fork] calendarId tags the Dienstfreie, t titles the Urlaube
  );
}

// Swaps are not applied optimistically: acceptance is checked server-side
// (ownership, start, Doppelbelegung) and may legitimately fail.
function useSwapMutation<TVars, TResult = unknown>(mutationFn: (vars: TVars) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation<TResult, SwapApiError, TVars>({
    mutationFn,
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: swapQueryKeys.all });
      queryClient.invalidateQueries({ queryKey: queryKeys.shifts.all });
      queryClient.invalidateQueries({ queryKey: ["shift-signups"] });
      queryClient.invalidateQueries({ queryKey: dayOffQueryKeys.all }); // [fork] a swap moves Dienstfreie with the Platz
      queryClient.invalidateQueries({ queryKey: rotationQueryKeys.all }); // [fork] SPEC 12.57: experience status follows the holders
    },
  });
}

export interface CreateSwapInput {
  shiftId: string;
  type: "exchange";
  targetUserId: string | null;
  requestedShiftId: string | null;
  note: string | null;
}

export const useCreateSwap = () =>
  useSwapMutation((input: CreateSwapInput) => request("/api/swaps", { method: "POST", body: JSON.stringify(input) }));

export const useAcceptSwap = () =>
  useSwapMutation(({ id, shiftId }: { id: string; shiftId?: string }) =>
    request<{ moves: SlotMove[] }>(`/api/swaps/${id}/accept`, {
      method: "POST",
      body: JSON.stringify({ shiftId: shiftId ?? null }),
    })
  );

export const useDeclineSwap = () =>
  useSwapMutation(({ id }: { id: string }) => request(`/api/swaps/${id}/decline`, { method: "POST" }));

export const useWithdrawSwap = () =>
  useSwapMutation(({ id }: { id: string }) => request(`/api/swaps/${id}/withdraw`, { method: "POST" }));

export const useHideSwap = () =>
  useSwapMutation(({ id, hidden }: { id: string; hidden: boolean }) =>
    request(`/api/swaps/${id}/hide`, { method: hidden ? "POST" : "DELETE" })
  );

export interface ForceSwapInput {
  shiftId: string;
  absentUserId: string;
  substituteUserId: string | null;
  note: string | null;
}

export const useForceSwap = () =>
  useSwapMutation((input: ForceSwapInput) =>
    request<{ moves: SlotMove[] }>("/api/swaps/force", { method: "POST", body: JSON.stringify(input) })
  );

export const useChooseCounter = () =>
  useSwapMutation(({ id, shiftId }: { id: string; shiftId: string }) =>
    request<{ moves: SlotMove[] }>(`/api/swaps/${id}/counter`, { method: "POST", body: JSON.stringify({ shiftId }) })
  );

export const useWaiveCounter = () =>
  useSwapMutation(({ id, reason }: { id: string; reason: string }) =>
    request(`/api/swaps/${id}/waive`, { method: "POST", body: JSON.stringify({ reason }) })
  );

export function useCounterCandidates(id: string | undefined) {
  return useQuery({
    queryKey: swapQueryKeys.counterCandidates(id ?? ""),
    queryFn: () => request<CounterCandidatesResponse>(`/api/swaps/${id}/counter-candidates`),
    enabled: Boolean(id),
  });
}
