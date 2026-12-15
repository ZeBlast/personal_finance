import { useCallback, useEffect, useState } from "react";
import { fetchShared } from "./useApi";
import type { Category } from "../types/api";

/**
 * The categories, loaded once per use. `reload` fetches them again after one is added, renamed,
 * archived or deleted. Archived categories are left out unless `includeInactive` is set.
 */
export function useCategories(includeInactive = false) {
  const [categories, setCategories] = useState<Category[] | null>(null);

  const load = useCallback(
    async (fresh: boolean): Promise<Category[]> => {
      try {
        const list = await fetchShared<Category[]>(
          `/categories${includeInactive ? "?includeInactive=1" : ""}`,
          fresh,
        );
        setCategories(list);
        return list;
      } catch {
        setCategories((previous) => previous ?? []);
        return [];
      }
    },
    [includeInactive],
  );

  // Several pickers on one page ask at the same moment and share one request.
  useEffect(() => {
    void load(false);
  }, [load]);

  // Called after a category was changed, so it always asks again.
  const reload = useCallback(() => load(true), [load]);

  return { categories, reload };
}

/** Marks a main category in a picker. */
export const MAIN_MARK = "■";
/** Indents a subcategory under its main category in a picker. */
export const SUB_MARK = "\u00a0\u00a0\u00a0\u00a0└\u00a0";

/**
 * Categories for a picker, each main category followed by its subcategories. `label` is what the
 * list shows and `depth` how far it is indented (1 for a subcategory under its main category): the
 * app's dropdown (Select) draws the hierarchy, so pass `data-depth={o.depth}` on the option.
 * `name` is the category's own name, for text elsewhere ("Always categorize as Gas").
 */
export function categoryOptions(
  categories: Category[],
): Array<{ id: number; label: string; name: string; sub: boolean; depth: number }> {
  const byId = new Map(categories.map((c) => [c.id, c]));
  return categories
    .map((c) => {
      const parent = c.parentId === null ? undefined : byId.get(c.parentId);
      return {
        id: c.id,
        name: c.name,
        sub: parent !== undefined,
        label: c.name,
        // A subcategory sorts right after its main category, before the next main one.
        sortKey: parent
          ? [parent.name.toLowerCase(), 1, c.name.toLowerCase()]
          : [c.name.toLowerCase(), 0, ""],
      };
    })
    .sort((a, b) => {
      const [an, al, ac] = a.sortKey;
      const [bn, bl, bc] = b.sortKey;
      return (
        String(an).localeCompare(String(bn)) ||
        Number(al) - Number(bl) ||
        String(ac).localeCompare(String(bc))
      );
    })
    .map(({ id, label, name, sub }) => ({ id, label, name, sub, depth: sub ? 1 : 0 }));
}
