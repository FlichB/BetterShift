"use client";

import { comparePeople } from "@/lib/people/names"; // [fork] SPEC 12.49
import { useMemo, useState } from "react";
import { useDutyExperience } from "@/hooks/useRotations"; // [fork] SPEC 12.57
import { useSwapDuties, type ForceSwapInput } from "@/hooks/useSwaps";
import type { Audience } from "@/components/swap/use-swap-offer-form";

/** Form state for forcing a swap of one Platz (spec D4): a named Einspringer or offen an alle. */
export function useForceSwapForm(calendarId: string, shiftId: string, absentUserId: string, holderIds: string[]) {
  const [audience, setAudience] = useState<Audience>("person");
  const [targetUserId, setTargetUserId] = useState("");
  const [note, setNote] = useState("");
  const duties = useSwapDuties(calendarId);
  const experience = useDutyExperience(shiftId); // [fork] SPEC 12.57

  const targets = useMemo(
    () => (duties.data?.members ?? []).filter((p) => !holderIds.includes(p.id)).sort(comparePeople), // [fork] SPEC 12.49
    [duties.data?.members, holderIds]
  );
  const canSubmit = (audience === "everyone" || targets.some((p) => p.id === targetUserId)) && note.length <= 200;
  const targetName = targets.find((p) => p.id === targetUserId)?.name ?? "?";
  const dayOffStays = duties.data?.duties.find((d) => d.shiftId === shiftId)?.dayOffStays ?? false; // [fork] SPEC 12.42

  // [fork] SPEC 12.57: the named Einspringer would leave the duty without an experienced person.
  const ids = experience.data?.experiencedIds ?? null;
  const noExperienced =
    ids !== null && audience === "person" && targetUserId !== "" &&
    ![...holderIds.filter((id) => id !== absentUserId), targetUserId].some((id) => ids.includes(id));

  const toInput =(): ForceSwapInput => ({
    shiftId,
    absentUserId,
    substituteUserId: audience === "person" ? targetUserId : null,
    note: note.trim() || null,
  });

  return {
    audience, setAudience,
    targetUserId, setTargetUserId, targetName,
    note, setNote,
    targets, dayOffStays, noExperienced,
    loading: duties.isLoading,
    canSubmit, toInput,
  };
}
