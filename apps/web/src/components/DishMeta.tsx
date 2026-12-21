import { ALLERGEN_LABELS, type Allergen, type VegType } from "@twiggy/shared";
import { Flame } from "lucide-react";
import { cx } from "@/lib/format";

/** The Indian food mark: green dot for veg, brown triangle for non-veg, yellow for egg. */
export function VegMark({ type, className }: { type: VegType; className?: string }) {
  const color = type === "veg" ? "border-green-600" : type === "egg" ? "border-amber-500" : "border-red-700";
  const fill = type === "veg" ? "bg-green-600" : type === "egg" ? "bg-amber-500" : "bg-red-700";
  const label = type === "veg" ? "Vegetarian" : type === "egg" ? "Contains egg" : "Non-vegetarian";
  return (
    <span
      className={cx(
        "inline-grid size-3.5 shrink-0 place-items-center rounded-[3px] border-[1.5px] bg-white",
        color,
        className,
      )}
      title={label}
      role="img"
      aria-label={label}
    >
      {type === "nonveg" ? (
        <span className="size-0 border-x-[3.5px] border-b-[6px] border-x-transparent border-b-red-700" />
      ) : (
        <span className={cx("size-1.5 rounded-full", fill)} />
      )}
    </span>
  );
}

export function Spice({ level }: { level: number }) {
  if (level <= 0) return <span className="text-xs text-stone-400">not spicy</span>;
  return (
    <span
      className="inline-flex items-center text-red-500"
      role="img"
      title={`Spice ${level} of 5`}
      aria-label={`Spice ${level} of 5`}
    >
      {Array.from({ length: Math.min(level, 5) }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length decorative list
        <Flame key={i} className="size-3" aria-hidden />
      ))}
    </span>
  );
}

export function AllergenChips({ allergens, max = 4 }: { allergens: Allergen[]; max?: number }) {
  if (!allergens.length) return null;
  const shown = allergens.slice(0, max);
  return (
    <span className="inline-flex flex-wrap gap-1">
      {shown.map((a) => (
        <span key={a} className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">
          {ALLERGEN_LABELS[a] ?? a}
        </span>
      ))}
      {allergens.length > max && (
        <span className="text-[11px] text-stone-500">+{allergens.length - max}</span>
      )}
    </span>
  );
}
