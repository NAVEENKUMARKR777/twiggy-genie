import { CITY_CENTRES, type City } from "@twiggy/shared";
import { describeWeatherCode, type WeatherNow } from "../domain/suggest";

export interface WeatherProvider {
  current(city: City): Promise<WeatherNow | null>;
}

export const noWeather: WeatherProvider = { current: async () => null };

/**
 * Current weather from Open-Meteo (free, no key). Only the city centre is sent, never a user's
 * address. Cached per city for 15 minutes; any failure simply means "no weather".
 */
export function openMeteoWeather(fetchImpl: typeof fetch = fetch): WeatherProvider {
  const cache = new Map<string, { at: number; value: WeatherNow | null }>();
  return {
    async current(city) {
      const hit = cache.get(city);
      if (hit && Date.now() - hit.at < 15 * 60_000) return hit.value;
      const c = CITY_CENTRES[city];
      let value: WeatherNow | null = null;
      try {
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${c.lat}&longitude=${c.lng}&current=temperature_2m,weather_code&timezone=Asia%2FKolkata`;
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(2000) });
        if (res.ok) {
          const body = (await res.json()) as { current?: { temperature_2m?: number; weather_code?: number } };
          const code = body.current?.weather_code;
          const described =
            typeof code === "number" ? describeWeatherCode(code) : { summary: "unknown", raining: false };
          value = {
            temperature_c:
              typeof body.current?.temperature_2m === "number" ? body.current.temperature_2m : null,
            raining: described.raining,
            summary: described.summary,
          };
        }
      } catch {
        value = null;
      }
      cache.set(city, { at: Date.now(), value });
      return value;
    },
  };
}
