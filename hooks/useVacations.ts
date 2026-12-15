"use client";

// [fork] Urlaub: board query and mutations (SPEC 12.43). Mutations invalidate everything a replan touches.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { request, type SwapApiError } from "@/hooks/useSwaps";
import { dayOffQueryKeys } from "@/lib/dayoff/query-keys";
import { queryKeys } from "@/lib/query-keys";
import { rotationQueryKeys } from "@/lib/rotation/query-keys";
import type { StaffingGap } from "@/lib/staffing/index";
import { swapQueryKeys } from "@/lib/swap/query-keys";
import { vacationQueryKeys } from "@/lib/vacation/query-keys";
import type {
  Assignment,
  CalendarVacationSetting,
  Decision,
  TeamPreview,
  VacationAction,
  VacationBoard,
  VacationPreview,
} from "@/lib/vacation/types";

/** `request` sets the JSON content type itself whenever a body is present. */
const send = (method: string, body?: unknown): RequestInit => ({
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
});

export function useVacationBoard(year: number, enabled = true) {
  return useQuery({
    queryKey: vacationQueryKeys.board(year),
    queryFn: () => request<VacationBoard>(`/api/vacations?year=${year}`),
    enabled,
    // Navigating the Urlaubskalender across a year keeps the page instead of flashing "loading".
    placeholderData: keepPreviousData,
  });
}

/**
 * Werktage the given range would leave understaffed (SPEC 12.44); only queried for a valid range
 * and while `enabled` (enter mode waits until a person is chosen). Informs, never blocks.
 */
export function useVacationStaffing(startDate: string, endDate: string, userId?: string, enabled = true) {
  return useQuery({
    queryKey: vacationQueryKeys.staffing(userId ?? null, startDate, endDate),
    // [fork] SPEC 12.56: overlaps = days on which the range overlaps the person's own duties.
    queryFn: () => request<{ gaps: StaffingGap[]; overlaps: string[] }>("/api/vacations/staffing", send("POST", { startDate, endDate, userId })),
    enabled: enabled && Boolean(startDate && endDate && startDate <= endDate),
    staleTime: 30_000,
  });
}

/** [fork] SPEC 12.56: without assignments the preview uses its suggestions; with them it checks the chosen ones. */
export interface PreviewVariables {
  action: VacationAction;
  assignments?: Assignment[];
}

export function usePreview() {
  return useMutation<VacationPreview, SwapApiError, PreviewVariables>({
    mutationFn: ({ action, assignments }) => request<VacationPreview>("/api/vacations/preview", send("POST", { action, assignments })),
  });
}

export interface VacationRangeInput {
  startDate: string;
  endDate: string;
  startTime: string | null;
  endTime: string | null;
  note: string | null;
}

export interface ChangeRequestInput {
  id: string;
  kind: "change" | "cancel";
  startDate?: string;
  endDate?: string;
  startTime?: string | null;
  endTime?: string | null;
  note: string | null;
}

// Not optimistic: the server decides the replan (and may refuse), so the UI waits for the response.
function useVacationMutation<TVars>(mutationFn: (vars: TVars) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation<unknown, SwapApiError, TVars>({
    mutationFn,
    // A replan changes Plätze, Dienstfreie and the calendar; refresh all of it.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: vacationQueryKeys.all }),
        queryClient.invalidateQueries({ queryKey: swapQueryKeys.all }),
        queryClient.invalidateQueries({ queryKey: dayOffQueryKeys.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.shifts.all }),
        queryClient.invalidateQueries({ queryKey: rotationQueryKeys.all }),
      ]),
  });
}

export function useVacationMutations() {
  return {
    request: useVacationMutation((b: VacationRangeInput) => request("/api/vacations", send("POST", b))),
    // [fork] SPEC 12.56: the dialog's Decision (Ersatz/Rücktausch, "Trotzdem genehmigen") travels in the same body.
    enter: useVacationMutation(({ decision, ...b }: VacationRangeInput & { userId: string; decision: Decision }) =>
      request("/api/vacations", send("POST", { ...b, ...decision }))
    ),
    withdraw: useVacationMutation((id: string) => request(`/api/vacations/${id}/withdraw`, send("POST"))),
    approve: useVacationMutation((v: { id: string; decision: Decision }) =>
      request(`/api/vacations/${v.id}/approve`, send("POST", { ...v.decision }))
    ),
    reject: useVacationMutation((v: { id: string; note: string }) =>
      request(`/api/vacations/${v.id}/reject`, send("POST", { note: v.note }))
    ),
    change: useVacationMutation(
      (v: { id: string; startDate: string; endDate: string; startTime: string | null; endTime: string | null; decision: Decision }) =>
        request(
          `/api/vacations/${v.id}`,
          send("PATCH", { startDate: v.startDate, endDate: v.endDate, startTime: v.startTime, endTime: v.endTime, ...v.decision })
        )
    ),
    cancel: useVacationMutation((id: string) => request(`/api/vacations/${id}`, send("DELETE"))),
    requestChange: useVacationMutation(({ id, ...body }: ChangeRequestInput) =>
      request(`/api/vacations/${id}/changes`, send("POST", body))
    ),
    approveChange: useVacationMutation((v: { id: string; decision: Decision }) =>
      request(`/api/vacation-changes/${v.id}/approve`, send("POST", { ...v.decision }))
    ),
    rejectChange: useVacationMutation((v: { id: string; note: string }) =>
      request(`/api/vacation-changes/${v.id}/reject`, send("POST", { note: v.note }))
    ),
    withdrawChange: useVacationMutation((id: string) => request(`/api/vacation-changes/${id}/withdraw`, send("POST"))),
    // [fork] SPEC 12.56: "Diensttausch anfordern" mails the person; the request stays pending.
    requestSwap: useVacationMutation((id: string) => request(`/api/vacations/${id}/request-swap`, send("POST"))),
  };
}

/** Whether the Urlaub entry points show: the caller may request or decides as Verwaltung (SPEC 12.45). */
export function useHasVacation(enabled: boolean): boolean {
  const board = useVacationBoard(new Date().getFullYear(), enabled);
  return Boolean(board.data?.canRequest || board.data?.isManager);
}

/** SPEC 12.45: the Urlaub switch of a calendar, for whoever manages its settings. */
export function useCalendarVacationSetting(calendarId: string, enabled = true) {
  return useQuery({
    queryKey: vacationQueryKeys.calendarSetting(calendarId),
    queryFn: () => request<CalendarVacationSetting>(`/api/calendars/${calendarId}/vacation-settings`),
    enabled,
    retry: false, // a caller without manageCalendarSettings gets 403; retrying cannot help
  });
}

export function useSetCalendarVacation(calendarId: string) {
  const queryClient = useQueryClient();
  const key = vacationQueryKeys.calendarSetting(calendarId);
  return useMutation<CalendarVacationSetting, SwapApiError, boolean, { previous?: CalendarVacationSetting }>({
    mutationFn: (enabled) => request<CalendarVacationSetting>(`/api/calendars/${calendarId}/vacation-settings`, send("PUT", { enabled })),
    onMutate: async (enabled) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<CalendarVacationSetting>(key);
      if (previous) queryClient.setQueryData<CalendarVacationSetting>(key, { ...previous, enabled });
      return { previous };
    },
    onError: (_error, _enabled, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: vacationQueryKeys.all }),
        queryClient.invalidateQueries({ queryKey: swapQueryKeys.calendarState(calendarId) }),
      ]),
  });
}

/** [fork] SPEC 12.53: what switching the team switch on would send. */
export function fetchTeamPreview(calendarId: string): Promise<TeamPreview> {
  return request<TeamPreview>(`/api/calendars/${calendarId}/vacation-settings?preview=team`);
}

/** [fork] SPEC 12.52: "Urlaub in Outlook ans Team schicken" of a calendar; optimistic like useSetCalendarVacation. */
export function useSetCalendarVacationTeamOutlook(calendarId: string) {
  const queryClient = useQueryClient();
  const key = vacationQueryKeys.calendarSetting(calendarId);
  return useMutation<CalendarVacationSetting, SwapApiError, boolean, { previous?: CalendarVacationSetting }>({
    mutationFn: (teamOutlook) => request<CalendarVacationSetting>(`/api/calendars/${calendarId}/vacation-settings`, send("PUT", { teamOutlook })),
    onMutate: async (teamOutlook) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<CalendarVacationSetting>(key);
      if (previous) queryClient.setQueryData<CalendarVacationSetting>(key, { ...previous, teamOutlook });
      return { previous };
    },
    onError: (_error, _teamOutlook, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
}
