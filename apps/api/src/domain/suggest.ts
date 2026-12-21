import type { Cuisine } from "@twiggy/shared";

export type MealSlot = "breakfast" | "lunch" | "snacks" | "dinner" | "late_night";

export const SLOT_LABELS: Record<MealSlot, string> = {
  breakfast: "Breakfast",
  lunch: "Lunch",
  snacks: "Evening snacks",
  dinner: "Dinner",
  late_night: "Late night",
};

/** Hour of day in India (IST, UTC+5:30), 0–23. */
export function istHour(now: Date): number {
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes() + 330;
  return Math.floor((minutes % 1440) / 60);
}

export function mealSlot(now: Date): MealSlot {
  const h = istHour(now);
  if (h >= 5 && h < 11) return "breakfast";
  if (h >= 11 && h < 16) return "lunch";
  if (h >= 16 && h < 19) return "snacks";
  if (h >= 19 && h < 23) return "dinner";
  return "late_night";
}

export interface WeatherNow {
  temperature_c: number | null;
  raining: boolean;
  summary: string;
}

/** WMO weather codes as used by Open-Meteo. */
export function describeWeatherCode(code: number): { summary: string; raining: boolean } {
  if (code === 0) return { summary: "clear sky", raining: false };
  if (code <= 3) return { summary: "partly cloudy", raining: false };
  if (code === 45 || code === 48) return { summary: "foggy", raining: false };
  if (code >= 51 && code <= 57) return { summary: "drizzle", raining: true };
  if (code >= 61 && code <= 67) return { summary: "rain", raining: true };
  if (code >= 71 && code <= 77) return { summary: "snow", raining: false };
  if (code >= 80 && code <= 82) return { summary: "rain showers", raining: true };
  if (code >= 95) return { summary: "thunderstorm", raining: true };
  return { summary: "mixed weather", raining: false };
}

/** What to look for when suggesting: a theme, the cuisines or dishes that fit it, and a spice band. */
export interface SuggestionTheme {
  title: string;
  reason: string;
  cuisines?: Cuisine[];
  baseNames?: string[];
  spiceMin?: number;
  spiceMax?: number;
  prompt: string;
}

const SLOT_THEMES: Record<MealSlot, SuggestionTheme[]> = {
  breakfast: [
    {
      title: "South Indian breakfast",
      reason: "A classic morning plate",
      baseNames: ["Idli Sambar", "Masala Dosa", "Medu Vada", "Rava Upma", "Mysore Masala Dosa"],
      prompt: "Suggest a South Indian breakfast",
    },
    {
      title: "Hearty paratha",
      reason: "Filling start to the day",
      baseNames: ["Aloo Paratha"],
      prompt: "I'd like an aloo paratha for breakfast",
    },
  ],
  lunch: [
    {
      title: "Biryani lunch",
      reason: "The lunchtime favourite",
      cuisines: ["Biryani"],
      prompt: "Find me a good biryani for lunch",
    },
    {
      title: "Light and healthy",
      reason: "Won't slow your afternoon down",
      cuisines: ["Healthy"],
      prompt: "Something light and healthy for lunch",
    },
    {
      title: "North Indian meal",
      reason: "Comfort food for lunch",
      cuisines: ["North Indian"],
      prompt: "A North Indian lunch",
    },
  ],
  snacks: [
    {
      title: "Evening chaat",
      reason: "Chai-time street food",
      cuisines: ["Street Food"],
      prompt: "Some street food snacks for the evening",
    },
    {
      title: "Something sweet",
      reason: "A small evening treat",
      cuisines: ["Desserts"],
      prompt: "A dessert for the evening",
    },
  ],
  dinner: [
    {
      title: "Biryani night",
      reason: "Dinner done right",
      cuisines: ["Biryani"],
      prompt: "A biryani for dinner",
    },
    {
      title: "North Indian dinner",
      reason: "Curries and breads",
      cuisines: ["North Indian"],
      prompt: "A North Indian dinner",
    },
    {
      title: "Indo-Chinese",
      reason: "Noodles, rice and Manchurian",
      cuisines: ["Chinese"],
      prompt: "Some Chinese food for dinner",
    },
  ],
  late_night: [
    {
      title: "Late-night biryani",
      reason: "For the midnight hunger",
      cuisines: ["Biryani"],
      prompt: "A late-night biryani",
    },
    {
      title: "Midnight dessert",
      reason: "Something sweet before bed",
      cuisines: ["Desserts"],
      prompt: "A dessert right now",
    },
  ],
};

export function suggestionThemes(
  slot: MealSlot,
  weather: WeatherNow | null,
  city: string,
): SuggestionTheme[] {
  const themes: SuggestionTheme[] = [];
  if (weather?.raining) {
    themes.push({
      title: "Rainy-day comfort",
      reason: `It's ${weather.summary} in ${city}: hot and spicy fits`,
      baseNames: [
        "Vada Pav",
        "Pav Bhaji",
        "Mysore Masala Dosa",
        "Chettinad Chicken",
        "Pani Puri",
        "Chilli Paneer",
      ],
      spiceMin: 3,
      prompt: "It's raining, suggest something hot and spicy",
    });
  } else if (weather?.temperature_c !== null && weather?.temperature_c !== undefined) {
    if (weather.temperature_c >= 32) {
      themes.push({
        title: "Beat the heat",
        reason: `It's ${Math.round(weather.temperature_c)}°C in ${city}: keep it light`,
        cuisines: ["Healthy", "Desserts"],
        spiceMax: 1,
        prompt: "It's hot out, suggest something light and cooling",
      });
    } else if (weather.temperature_c <= 18) {
      themes.push({
        title: "Warm and spicy",
        reason: `It's ${Math.round(weather.temperature_c)}°C in ${city}: something warming`,
        spiceMin: 3,
        cuisines: ["North Indian", "Biryani", "South Indian"],
        prompt: "It's cold, suggest something warm and spicy",
      });
    }
  }
  themes.push(...SLOT_THEMES[slot]);
  return themes;
}
