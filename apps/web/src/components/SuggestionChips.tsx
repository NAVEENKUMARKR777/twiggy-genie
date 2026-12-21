"use client";

import { useQuery } from "@tanstack/react-query";
import type { SuggestionsView } from "@twiggy/shared";
import { CloudRain, Sparkles, Sun } from "lucide-react";
import { api } from "@/lib/api";
import { rupees } from "@/lib/format";

/** Picks for right now: meal time in India, the weather in the user's city and their usual order. */
export function SuggestionChips({ onPick, disabled }: { onPick(prompt: string): void; disabled?: boolean }) {
  const { data } = useQuery({
    queryKey: ["suggestions"],
    queryFn: () => api<SuggestionsView>("/api/suggestions"),
    staleTime: 5 * 60_000,
  });
  if (!data?.suggestions.length) return null;
  const WeatherIcon = data.weather?.raining ? CloudRain : Sun;
  return (
    <section aria-label="Suggestions" className="w-full">
      <p className="mb-2 flex items-center justify-center gap-1.5 text-xs text-stone-500">
        <Sparkles className="size-3.5 text-brand-500" aria-hidden />
        {data.slot}
        {data.weather && (
          <>
            <span aria-hidden>·</span>
            <WeatherIcon className="size-3.5" aria-hidden />
            {data.weather.summary}
            {data.weather.temperature_c !== null && `, ${Math.round(data.weather.temperature_c)}°C`}
          </>
        )}
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {data.suggestions.map((s) => (
          <button
            key={s.title + s.prompt}
            type="button"
            disabled={disabled}
            onClick={() => onPick(s.dish ? `${s.dish.name} from ${s.dish.restaurant_name}` : s.prompt)}
            className="card flex flex-col items-start gap-0.5 px-3 py-2.5 text-left transition hover:border-brand-300 hover:bg-brand-50/40 disabled:opacity-50"
          >
            <span className="text-sm font-medium text-stone-900">{s.title}</span>
            <span className="text-xs text-stone-500">
              {s.dish
                ? `${s.dish.name} · ${s.dish.restaurant_name} · ${rupees(s.dish.price)} · ${s.dish.eta_minutes} min`
                : s.reason}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
