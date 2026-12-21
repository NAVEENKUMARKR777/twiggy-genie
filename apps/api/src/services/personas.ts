import { type Allergen, type City, type Diet, LOCALITIES } from "@twiggy/shared";
import type { Profile } from "./users";

export type PersonaKey = "veg" | "nonveg" | "jain" | "egg";

export interface PastOrderSpec {
  daysAgo: number;
  hourIst: number;
  items: Array<[baseName: string, quantity: number]>;
}

export interface Persona {
  key: PersonaKey;
  name: string;
  email: string;
  blurb: string;
  profile: Profile;
  history: PastOrderSpec[];
}

function at(city: City, locality: string, address: string) {
  const l = LOCALITIES[city].find((x) => x.name === locality)!;
  return { city, locality: l.name, addressLine: address, lat: l.lat, lng: l.lng };
}

function profile(
  diet: Diet,
  allergens: Allergen[],
  place: ReturnType<typeof at>,
  defaultBudget: number | null,
): Profile {
  return { diet, allergens, avoidKeywords: [], defaultBudget, ...place };
}

/** Demo accounts. Each has a delivered order history so preference memory has something to learn from. */
export const PERSONAS: Persona[] = [
  {
    key: "veg",
    name: "Asha",
    email: "demo-veg@twiggy.test",
    blurb: "Vegetarian · peanut allergy · Bengaluru",
    profile: profile(
      "veg",
      ["peanut"],
      at("Bengaluru", "Koramangala", "14 5th Block, Koramangala, Bengaluru"),
      400,
    ),
    history: [
      { daysAgo: 2, hourIst: 9, items: [["Masala Dosa", 2]] },
      {
        daysAgo: 6,
        hourIst: 20,
        items: [
          ["Paneer Butter Masala", 1],
          ["Jeera Rice", 1],
        ],
      },
      {
        daysAgo: 11,
        hourIst: 8,
        items: [
          ["Masala Dosa", 1],
          ["Medu Vada", 1],
        ],
      },
      { daysAgo: 19, hourIst: 13, items: [["Veg Dum Biryani", 1]] },
    ],
  },
  {
    key: "nonveg",
    name: "Rahul",
    email: "demo-nonveg@twiggy.test",
    blurb: "Non-veg · shellfish allergy · Hyderabad",
    profile: profile(
      "nonveg",
      ["shellfish"],
      at("Hyderabad", "Banjara Hills", "Road No. 12, Banjara Hills, Hyderabad"),
      600,
    ),
    history: [
      { daysAgo: 3, hourIst: 21, items: [["Hyderabadi Chicken Biryani", 2]] },
      { daysAgo: 8, hourIst: 13, items: [["Mutton Biryani", 1]] },
      { daysAgo: 15, hourIst: 20, items: [["Hyderabadi Chicken Biryani", 1]] },
      { daysAgo: 22, hourIst: 19, items: [["Chettinad Chicken", 1]] },
    ],
  },
  {
    key: "jain",
    name: "Meera",
    email: "demo-jain@twiggy.test",
    blurb: "Jain · Mumbai",
    profile: profile("jain", [], at("Mumbai", "Bandra West", "Hill Road, Bandra West, Mumbai"), 500),
    history: [
      {
        daysAgo: 1,
        hourIst: 13,
        items: [
          ["Paneer Butter Masala", 1],
          ["Jeera Rice", 1],
        ],
      },
      { daysAgo: 5, hourIst: 9, items: [["Idli Sambar", 2]] },
      { daysAgo: 12, hourIst: 14, items: [["Millet Khichdi", 1]] },
    ],
  },
  {
    key: "egg",
    name: "Kabir",
    email: "demo-egg@twiggy.test",
    blurb: "Eggetarian · tree-nut allergy · Delhi",
    profile: profile(
      "eggetarian",
      ["tree_nut"],
      at("Delhi", "Connaught Place", "Block E, Connaught Place, New Delhi"),
      450,
    ),
    history: [
      { daysAgo: 2, hourIst: 21, items: [["Egg Biryani", 1]] },
      { daysAgo: 7, hourIst: 17, items: [["Chocolate Brownie", 2]] },
      { daysAgo: 13, hourIst: 9, items: [["Aloo Paratha", 2]] },
    ],
  },
];

export function personaByKey(key: string): Persona | undefined {
  return PERSONAS.find((p) => p.key === key);
}
