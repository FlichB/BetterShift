// [fork] SPEC 12.58: a colleague's vacation as a VacationView, so the Urlaubskalender and the
// details dialog can show it; the fields staff never get stay empty.
import type { ColleagueVacation, VacationView } from "@/lib/vacation/types";

export function colleagueView(c: ColleagueVacation): VacationView {
  return { ...c, note: null, decisionNote: null, direct: false, pendingChange: null, overlaps: [], swapRequested: false };
}
