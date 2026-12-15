"use client";

// [fork] Urlaubskalender for the Verwaltung: one row per person on a time axis, in three views
// (Jahr = 12 months, 5 Wochen, Woche). Every entry is a button that opens its details.
// Below the sm breakpoint a plain list per person replaces the grid.
import type { CSSProperties } from "react";
import { useLocale, useTranslations } from "next-intl";
import { format } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ChoiceChips } from "@/components/form-kit";
import { parseLocalDate } from "@/lib/date-utils";
import { getDateLocale } from "@/lib/locales";
import { personLabel } from "@/lib/people/names"; // [fork] SPEC 12.49
import { VACATION_COLOR } from "@/lib/rotation/places";
import {
  calendarWindow,
  focusWithYear,
  isoWeek,
  isWeekend,
  monthStarts,
  navYear,
  spanInWindow,
  stepFocus,
  windowDates,
  type CalendarWindow,
  type VacationCalendarView,
} from "@/lib/vacation/calendar-window";
import type { VacationView } from "@/lib/vacation/types";
import { cn } from "@/lib/utils";
import { todayLocal, useVacationFormat } from "@/components/vacation/use-vacation-format";

// Pending requests are striped so they read as "not decided yet" without relying on colour alone.
const pendingStripes = {
  backgroundImage: "repeating-linear-gradient(135deg, transparent 0 4px, rgb(255 255 255 / 0.55) 4px 7px)",
};
const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1";
// Briefly marks the entry the "Vorschau" button of an open request points at.
const highlightRing = "z-10 ring-2 ring-amber-500 ring-offset-2 ring-offset-surface-card animate-pulse";

export function YearSwitcher({ year, onChange }: { year: number; onChange: (year: number) => void }) {
  const t = useTranslations();
  return (
    <div className="flex items-center gap-1">
      <Button size="sm" variant="ghost" aria-label={t("common.previous")} onClick={() => onChange(year - 1)}>
        <ChevronLeft className="size-4" />
      </Button>
      <span className="min-w-[3.5rem] text-center text-[15px] font-semibold tabular-nums text-fg-strong">{year}</span>
      <Button size="sm" variant="ghost" aria-label={t("common.next")} onClick={() => onChange(year + 1)}>
        <ChevronRight className="size-4" />
      </Button>
    </div>
  );
}

/** View switch, year control and arrows that move the window by the view's step (month, week, day), with the window between them. */
export function CalendarNavigation({
  view,
  focus,
  onViewChange,
  onFocusChange,
}: {
  view: VacationCalendarView;
  focus: string;
  onViewChange: (view: VacationCalendarView) => void;
  onFocusChange: (focus: string) => void;
}) {
  const t = useTranslations();
  const fmt = useVacationFormat();
  const dateLocale = getDateLocale(useLocale());
  const year = navYear(view, focus);
  const win = calendarWindow(view, focus);
  const monthYear = (date: string) => format(parseLocalDate(date), "MMM yyyy", { locale: dateLocale });
  // Literal keys per view so the i18n check sees every text.
  const labels =
    view === "year"
      ? { slider: t("vacation.nav.slider.year"), prev: t("vacation.nav.prev.year"), next: t("vacation.nav.next.year") }
      : view === "weeks"
        ? { slider: t("vacation.nav.slider.weeks"), prev: t("vacation.nav.prev.weeks"), next: t("vacation.nav.next.weeks") }
        : { slider: t("vacation.nav.slider.week"), prev: t("vacation.nav.prev.week"), next: t("vacation.nav.next.week") };
  const caption =
    view === "year"
      ? `${monthYear(win.from)} – ${monthYear(win.to)}`
      : view === "weeks"
        ? `${t("vacation.nav.weekNumber", { week: isoWeek(focus).week })} · ${fmt.formatRange(win.from, win.to)}`
        : fmt.formatRange(win.from, win.to);

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChoiceChips<VacationCalendarView>
          value={view}
          onChange={onViewChange}
          label={t("vacation.view.label")}
          options={[
            { value: "year", label: t("vacation.view.year") },
            { value: "weeks", label: t("vacation.view.weeks") },
            { value: "week", label: t("vacation.view.week") },
          ]}
        />
        <Button size="sm" variant="outline" onClick={() => onFocusChange(todayLocal())}>
          {t("vacation.nav.today")}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <YearSwitcher year={year} onChange={(y) => onFocusChange(focusWithYear(view, focus, y))} />
        <div role="group" aria-label={labels.slider} className="flex min-w-[12rem] flex-1 items-center gap-1">
          <Button size="sm" variant="ghost" aria-label={labels.prev} title={labels.prev} onClick={() => onFocusChange(stepFocus(view, focus, -1))}>
            <ChevronLeft className="size-4" />
          </Button>
          <span className="min-w-0 flex-1 text-center text-[13px] font-medium tabular-nums text-fg-strong" aria-live="polite">
            {caption}
          </span>
          <Button size="sm" variant="ghost" aria-label={labels.next} title={labels.next} onClick={() => onFocusChange(stepFocus(view, focus, 1))}>
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Column headers: months (Jahr), calendar weeks + weekday + day (5 Wochen), weekday + date (Woche). */
function AxisHeader({ view, win, dates, today }: { view: VacationCalendarView; win: CalendarWindow; dates: string[]; today: string }) {
  const t = useTranslations();
  const dateLocale = getDateLocale(useLocale());
  const fmtDate = (date: string, pattern: string) => format(parseLocalDate(date), pattern, { locale: dateLocale });
  const pct = (offset: number) => `${(offset / win.days) * 100}%`;

  if (view === "year") {
    return (
      <div className="relative h-4 flex-1 text-[11px] text-fg-tertiary">
        {monthStarts(win).map((m) => (
          <span key={m.date} className="absolute top-0 whitespace-nowrap pl-1" style={{ left: pct(m.offset) }}>
            {/* The year shows where it changes inside the window */}
            {fmtDate(m.date, m.offset > 0 && m.date.endsWith("-01-01") ? "MMM yy" : "MMM")}
          </span>
        ))}
      </div>
    );
  }
  return (
    <div className="flex flex-1 flex-col">
      {view === "weeks" && (
        <div className="flex text-[11px] text-fg-tertiary">
          {dates
            .filter((_, i) => i % 7 === 0)
            .map((monday) => (
              <span key={monday} className="flex-1 border-l border-line pl-1">
                {t("vacation.nav.weekNumber", { week: isoWeek(monday).week })}
              </span>
            ))}
        </div>
      )}
      <div className="flex">
        {dates.map((date) => (
          <div
            key={date}
            className={cn(
              "flex min-w-0 flex-1 flex-col items-center rounded-t-[4px] py-0.5 leading-tight",
              view === "weeks" ? "text-[10px]" : "text-[12px]",
              isWeekend(date) ? "text-fg-tertiary" : "text-fg-secondary",
              date === today && "bg-brand-soft font-semibold text-brand-ink"
            )}
          >
            <span>{fmtDate(date, view === "weeks" ? "EEEEE" : "EEEEEE")}</span>
            <span className="tabular-nums">{fmtDate(date, view === "weeks" ? "d" : "dd.MM.")}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function VacationCalendar({
  view,
  focus,
  people,
  team,
  highlightId,
  onOpen,
}: {
  view: VacationCalendarView;
  focus: string;
  people: { id: string; name: string; nickname: string | null }[];
  team: VacationView[];
  /** The entry to mark briefly (Vorschau of an open request). */
  highlightId: string | null;
  onOpen: (vacation: VacationView) => void;
}) {
  const t = useTranslations();
  const fmt = useVacationFormat();
  const today = todayLocal();
  const win = calendarWindow(view, focus);
  const dates = view === "year" ? [] : windowDates(win);
  const pct = (offset: number) => `${(offset / win.days) * 100}%`;
  const todaySpan = spanInWindow(win, today, today);

  const byPerson = new Map<string, { vacation: VacationView; offset: number; length: number }[]>();
  for (const v of team) {
    const span = spanInWindow(win, v.startDate, v.endDate);
    if (span) byPerson.set(v.user.id, [...(byPerson.get(v.user.id) ?? []), { vacation: v, ...span }]);
  }
  const listed = people.filter((p) => byPerson.has(p.id));
  // [fork] SPEC 12.56: screen readers hear the overlap through the entry's label.
  const label = (v: VacationView) =>
    `${personLabel(v.user)}: ${v.startTime ? `${t("vacation.kindName.timed")}, ` : ""}${fmt.formatSpan(v)} · ${fmt.statusLabel(v.status)}${
      v.overlaps.length > 0 ? ` · ${t("vacation.overlapNote", { dates: v.overlaps.map((d) => fmt.short(d)).join(", ") })}` : ""
    }`;
  const hasOverlaps = [...byPerson.values()].some((entries) => entries.some(({ vacation }) => vacation.overlaps.length > 0));
  const rowHeight = view === "year" ? "h-5" : view === "weeks" ? "h-6" : "h-9";

  /** [fork] SPEC 12.56: a red frame on each day a whole-day vacation overlaps an own duty. */
  const overlapMarkers = (v: VacationView) =>
    v.startTime
      ? []
      : v.overlaps.flatMap((date) => {
          const span = spanInWindow(win, date, date);
          return span
            ? [
                <span
                  key={`${v.id}-overlap-${date}`}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 rounded-[3px] border-2 border-red-600 dark:border-red-400"
                  style={{ left: pct(span.offset), width: pct(1), minWidth: 4 }}
                />,
              ]
            : [];
        });

  const entry = (v: VacationView, offset: number, length: number) => {
    const approved = v.status === "approved";
    const common = {
      type: "button" as const,
      title: label(v),
      "aria-label": label(v),
      onClick: () => onOpen(v),
    };
    const highlighted = highlightId === v.id;
    // SPEC 12.46: a timed absence never fills a day
    if (v.startTime) {
      if (view === "year") {
        // A dot on the day; the button around it keeps a usable hit area.
        return (
          <button
            key={v.id}
            {...common}
            className={cn("absolute inset-y-0 flex w-3 -translate-x-1/2 items-end justify-center rounded-sm pb-0.5", focusRing, highlighted && highlightRing)}
            style={{ left: pct(offset + 0.5) }}
          >
            <span className="size-1.5 rounded-full" style={{ backgroundColor: VACATION_COLOR }} />
          </button>
        );
      }
      const style: CSSProperties = { left: pct(offset), width: pct(1), ...(approved ? {} : pendingStripes) };
      return (
        <button
          key={v.id}
          {...common}
          className={cn(
            "absolute inset-y-1 overflow-hidden rounded-[3px] border border-violet-500 bg-violet-100 px-0.5 text-[10.5px] font-medium leading-none text-violet-900 dark:bg-violet-950 dark:text-violet-100",
            view === "week" && "inset-y-1.5 text-left text-[11px]",
            focusRing,
            highlighted && highlightRing
          )}
          style={style}
        >
          {view === "week" && (
            <span className="block truncate tabular-nums">
              {v.startTime}–{v.endTime}
            </span>
          )}
        </button>
      );
    }
    return (
      <button
        key={v.id}
        {...common}
        className={cn(
          "absolute inset-y-0.5 overflow-hidden rounded-[3px] px-1 text-left text-[11px] font-medium text-white",
          approved ? "bg-violet-600" : "bg-violet-300 text-violet-950",
          focusRing,
          highlighted && highlightRing
        )}
        style={{ left: pct(offset), width: pct(length), minWidth: 3, ...(approved ? {} : pendingStripes) }}
      >
        {view === "week" && (
          <span className="block truncate">
            {t("vacation.kindName.full")}
            {approved ? "" : ` · ${fmt.statusLabel(v.status)}`}
          </span>
        )}
      </button>
    );
  };

  return (
    <>
      {/* Grid from sm up */}
      <div className="hidden rounded-[11px] border border-line bg-surface-card px-3.5 py-3 sm:block">
        <div className="flex items-end">
          <div className="w-28 shrink-0" />
          <AxisHeader view={view} win={win} dates={dates} today={today} />
        </div>
        <div className="flex flex-col">
          {people.map((p) => (
            <div key={p.id} className="flex items-center border-t border-line py-1">
              <div className="w-28 shrink-0 truncate pr-2 text-[13px] text-fg-body">{personLabel(p)}</div>
              <div className={cn("relative flex-1", rowHeight)}>
                {view === "year" ? (
                  <>
                    {monthStarts(win).map((m) => (
                      <span key={m.date} className="absolute inset-y-0 border-l border-line" style={{ left: pct(m.offset) }} />
                    ))}
                    {todaySpan && <span className="absolute inset-y-0 border-l-2 border-brand/60" style={{ left: pct(todaySpan.offset + 0.5) }} />}
                  </>
                ) : (
                  <div className="absolute inset-0 flex" aria-hidden="true">
                    {dates.map((date) => (
                      <span
                        key={date}
                        className={cn(
                          "flex-1 border-l border-line/60",
                          isWeekend(date) && "bg-surface-panel",
                          date === today && "bg-brand-soft"
                        )}
                      />
                    ))}
                  </div>
                )}
                {(byPerson.get(p.id) ?? []).flatMap(({ vacation, offset, length }) => [
                  entry(vacation, offset, length),
                  ...overlapMarkers(vacation),
                ])}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* List below sm */}
      <div className="flex flex-col gap-1.5 rounded-[11px] border border-line bg-surface-card px-3.5 py-3 sm:hidden">
        {listed.length === 0 ? (
          <p className="text-[13px] text-fg-tertiary">{t("vacation.emptyCalendar")}</p>
        ) : (
          listed.map((p) => (
            <div key={p.id} className="text-[13px] text-fg-body">
              <span className="font-medium text-fg-strong">{personLabel(p)}:</span>{" "}
              {(byPerson.get(p.id) ?? []).map(({ vacation: v }, i) => (
                <span key={v.id}>
                  {i > 0 && ", "}
                  <button
                    type="button"
                    aria-label={label(v)}
                    onClick={() => onOpen(v)}
                    className={cn(
                      "rounded-sm text-left underline decoration-line underline-offset-2 hover:decoration-fg-tertiary",
                      focusRing,
                      highlightId === v.id && "bg-amber-100 dark:bg-amber-950",
                      v.overlaps.length > 0 && "border-2 border-red-600 px-0.5 dark:border-red-400"
                    )}
                  >
                    {v.startTime ? `${fmt.short(v.startDate)} ${v.startTime}–${v.endTime}` : `${fmt.short(v.startDate)}–${fmt.short(v.endDate)}`}
                    {v.status === "pending" ? ` (${fmt.statusLabel(v.status)})` : ""}
                  </button>
                </span>
              ))}
            </div>
          ))
        )}
      </div>
      {hasOverlaps && (
        <p className="flex items-center gap-2 text-[12px] text-fg-secondary">
          <span aria-hidden="true" className="inline-block size-3 shrink-0 rounded-[3px] border-2 border-red-600 dark:border-red-400" />
          {t("vacation.overlapLegend")}
        </p>
      )}
    </>
  );
}
