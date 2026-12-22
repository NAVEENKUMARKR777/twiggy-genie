import type { Suggestion, SuggestionsView } from "@twiggy/shared";
import type { AppContext } from "../context";
import { mealSlot, SLOT_LABELS, type SuggestionTheme, suggestionThemes } from "../domain/suggest";
import { formatRupees } from "../domain/text";
import { deliveryPoint } from "./cart";
import { type CatalogDish, dishSafety, loadCatalog, toDishSummary, travelFor } from "./catalog";
import { preferenceSummary } from "./memory";
import { eaterConstraints, type UserContext } from "./users";

const MAX_SUGGESTIONS = 4;
/** Dish picks to offer at least: themes can be too narrow for a strict diet. */
const MIN_DISH_PICKS = 3;

/**
 * Suggestions for right now: the meal slot in India time, the weather in the user's city and
 * their usual order. Every pick is safe for the user and from a restaurant accepting orders in
 * their city.
 */
export async function getSuggestions(ctx: AppContext, user: UserContext): Promise<SuggestionsView> {
  const now = ctx.now();
  const slot = mealSlot(now);
  const [catalog, weather, prefs] = await Promise.all([
    loadCatalog(ctx.db),
    ctx.weather.current(user.profile.city).catch(() => null),
    preferenceSummary(ctx, user).catch(() => null),
  ]);
  const point = deliveryPoint(user.profile);
  const constraints = eaterConstraints(user.profile);
  const budget = user.profile.defaultBudget;

  const candidates = catalog.restaurants
    .filter((r) => r.city === user.profile.city && r.isOpen)
    .flatMap((r) => {
      const travel = travelFor(r, point).minutes;
      return (catalog.dishesByRestaurant.get(r.id) ?? [])
        .filter((d) => dishSafety(d, constraints).safe)
        .map((d) => ({ dish: d, restaurant: r, travel }));
    });

  const used = new Set<string>();
  const suggestions: Suggestion[] = [];

  const usual = prefs?.usual_items.find((u) => u.accepting_orders);
  if (usual) {
    suggestions.push({
      title: "Your usual",
      reason: `You've ordered it ${usual.times_ordered}× from ${usual.restaurant_name}`,
      prompt: `Order my usual ${usual.name} from ${usual.restaurant_name}`,
    });
  }

  const fits = (theme: SuggestionTheme, d: CatalogDish, cuisine: string) =>
    (!theme.baseNames || theme.baseNames.includes(d.baseName)) &&
    (!theme.cuisines || theme.cuisines.some((c) => c === cuisine)) &&
    (theme.spiceMin === undefined || d.spiceLevel >= theme.spiceMin) &&
    (theme.spiceMax === undefined || d.spiceLevel <= theme.spiceMax) &&
    (!budget || d.price <= budget);

  const byQuality = (a: (typeof candidates)[number], b: (typeof candidates)[number]) =>
    b.dish.rating * b.restaurant.rating - a.dish.rating * a.restaurant.rating ||
    a.dish.prepMinutes + a.travel - (b.dish.prepMinutes + b.travel);

  for (const theme of suggestionThemes(slot, weather, user.profile.city)) {
    if (suggestions.length >= MAX_SUGGESTIONS) break;
    const best = candidates
      .filter((c) => !used.has(c.dish.baseName) && fits(theme, c.dish, c.restaurant.cuisine))
      .sort(byQuality)[0];
    if (!best) continue;
    used.add(best.dish.baseName);
    const summary = toDishSummary(best.dish, best.travel);
    suggestions.push({
      title: theme.title,
      reason: `${theme.reason}: ${best.dish.name} at ${best.restaurant.name}, ${formatRupees(best.dish.price)}, ${summary.eta_minutes} min`,
      prompt: theme.prompt,
      dish: { ...summary, restaurant_name: best.restaurant.name },
    });
  }

  // Top up with the best-rated safe dishes nearby, so there is always a real choice to offer.
  const dishPicks = () => suggestions.filter((s) => s.dish).length;
  const extras = candidates.filter((c) => !budget || c.dish.price <= budget).sort(byQuality);
  for (const c of extras) {
    if (dishPicks() >= MIN_DISH_PICKS || suggestions.length >= MAX_SUGGESTIONS) break;
    if (used.has(c.dish.baseName)) continue;
    used.add(c.dish.baseName);
    const summary = toDishSummary(c.dish, c.travel);
    suggestions.push({
      title: "Top rated near you",
      reason: `Top rated near you: ${c.dish.name} at ${c.restaurant.name}, ${formatRupees(c.dish.price)}, ${summary.eta_minutes} min`,
      prompt: `Order ${c.dish.name} from ${c.restaurant.name}`,
      dish: { ...summary, restaurant_name: c.restaurant.name },
    });
  }

  return {
    slot: SLOT_LABELS[slot],
    weather: weather
      ? { summary: weather.summary, temperature_c: weather.temperature_c, raining: weather.raining }
      : null,
    suggestions,
  };
}
