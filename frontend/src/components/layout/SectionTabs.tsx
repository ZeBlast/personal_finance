import { useEffect, useRef } from "react";
import { NavLink, useLocation } from "react-router-dom";
import type { AppArea, AppRoute } from "../../app/routes";
import { NavBadge, useBadges, type Badges } from "./NavBadge";

/** Neighbouring sections of the same group, in order (a section with no group is a run of its own). */
export function runsOf(
  sections: AppRoute[],
): Array<{ group: string | null; sections: AppRoute[] }> {
  const runs: Array<{ group: string | null; sections: AppRoute[] }> = [];
  for (const s of sections) {
    const group = s.group ?? null;
    const last = runs[runs.length - 1];
    if (last && group !== null && last.group === group) last.sections.push(s);
    else runs.push({ group, sections: [s] });
  }
  return runs;
}

function Tab({ section, badges }: { section: AppRoute; badges: Badges }) {
  return (
    <NavLink
      to={section.path}
      // The first section shares the area's address: only an exact match marks it.
      end
      className={({ isActive }) =>
        `-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm whitespace-nowrap ${
          isActive
            ? "border-brand-600 font-medium text-brand-700 dark:text-brand-300"
            : "border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
        }`
      }
    >
      {section.label}
      <NavBadge badge={badges[section.path] ?? null} />
    </NavLink>
  );
}

/**
 * The sections of an area (Transactions: Activity, Review, Categories & rules), as one row of tabs
 * above the page. Each section has its own address, so Back, Forward and links work. When the tabs
 * do not fit, the row scrolls sideways instead of wrapping, and the open tab is kept in view.
 *
 * Sections with a group (Planning, Reports) sit together, the group's name in small letters above
 * its tabs and a thin line between groups. The name goes above rather than beside, so grouping
 * adds no width to the row.
 */
export function SectionTabs({ area }: { area: AppArea }) {
  const badges = useBadges();
  const { pathname } = useLocation();
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    nav.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [pathname]);
  if (area.sections.length < 2) return null;
  const runs = runsOf(area.sections);
  const grouped = runs.some((r) => r.group !== null);
  return (
    <nav
      ref={nav}
      aria-label={`${area.label} sections`}
      // The bottom padding holds the tabs' 1px overlap so the row does not scroll up and down.
      className="mb-4 flex items-end gap-1 overflow-x-auto border-b pb-px border-slate-200 dark:border-slate-700"
    >
      {grouped
        ? runs.map((run, i) => (
            <div
              key={run.sections[0]!.path}
              role={run.group ? "group" : undefined}
              aria-label={run.group ?? undefined}
              className={`flex shrink-0 flex-col ${
                i > 0 ? "border-l border-slate-200 pl-1 dark:border-slate-700" : ""
              }`}
            >
              {run.group && (
                <span
                  aria-hidden="true"
                  className="px-3 pt-0.5 text-[10px] leading-3 font-semibold tracking-wide whitespace-nowrap text-slate-500 uppercase dark:text-slate-400"
                >
                  {run.group}
                </span>
              )}
              <div className="flex gap-1">
                {run.sections.map((s) => (
                  <Tab key={s.path} section={s} badges={badges} />
                ))}
              </div>
            </div>
          ))
        : area.sections.map((s) => <Tab key={s.path} section={s} badges={badges} />)}
    </nav>
  );
}
