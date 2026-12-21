export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Pune", "Chennai"] as const;
export type City = (typeof CITIES)[number];

export const CUISINES = [
  "South Indian",
  "North Indian",
  "Chinese",
  "Biryani",
  "Street Food",
  "Healthy",
  "Desserts",
  "Seafood",
] as const;
export type Cuisine = (typeof CUISINES)[number];

/** The seven allergen tags used by the dataset. */
export const ALLERGENS = ["gluten", "tree_nut", "peanut", "soy", "dairy", "egg", "shellfish"] as const;
export type Allergen = (typeof ALLERGENS)[number];

export const ALLERGEN_LABELS: Record<Allergen, string> = {
  gluten: "Gluten",
  tree_nut: "Tree nuts",
  peanut: "Peanut",
  soy: "Soy",
  dairy: "Dairy",
  egg: "Egg",
  shellfish: "Shellfish",
};

/** Ordered from strictest to most permissive. */
export const DIETS = ["jain", "veg", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const DIET_LABELS: Record<Diet, string> = {
  jain: "Jain",
  veg: "Vegetarian",
  eggetarian: "Eggetarian",
  nonveg: "Non-vegetarian",
};

export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const STATUS_LABELS: Record<OrderStatus, string> = {
  PLACED: "Order placed",
  ACCEPTED: "Restaurant accepted",
  PREPARING: "Being prepared",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

/** Orders strictly above this amount (in rupees) need a second, explicit confirmation. */
export const HIGH_VALUE_THRESHOLD = 2000;

export interface Locality {
  name: string;
  lat: number;
  lng: number;
}

/** Preset delivery localities per city (approximate coordinates), used by signup and demo users. */
export const LOCALITIES: Record<City, Locality[]> = {
  Bengaluru: [
    { name: "MG Road", lat: 12.9756, lng: 77.605 },
    { name: "Koramangala", lat: 12.9352, lng: 77.6245 },
    { name: "Indiranagar", lat: 12.9719, lng: 77.6412 },
    { name: "Jayanagar", lat: 12.9299, lng: 77.5826 },
    { name: "HSR Layout", lat: 12.9116, lng: 77.6474 },
    { name: "Malleshwaram", lat: 13.0031, lng: 77.5643 },
  ],
  Mumbai: [
    { name: "Bandra West", lat: 19.0596, lng: 72.8295 },
    { name: "Andheri East", lat: 19.1136, lng: 72.8697 },
    { name: "Powai", lat: 19.1176, lng: 72.906 },
    { name: "Dadar", lat: 19.0178, lng: 72.8478 },
    { name: "Lower Parel", lat: 18.9953, lng: 72.8306 },
    { name: "Chembur", lat: 19.0522, lng: 72.9005 },
  ],
  Delhi: [
    { name: "Connaught Place", lat: 28.6315, lng: 77.2167 },
    { name: "Karol Bagh", lat: 28.6519, lng: 77.1909 },
    { name: "Lajpat Nagar", lat: 28.5677, lng: 77.2433 },
    { name: "Hauz Khas", lat: 28.5494, lng: 77.2001 },
    { name: "Rajouri Garden", lat: 28.6415, lng: 77.1209 },
    { name: "Mayur Vihar", lat: 28.604, lng: 77.294 },
  ],
  Hyderabad: [
    { name: "Banjara Hills", lat: 17.4126, lng: 78.4482 },
    { name: "Jubilee Hills", lat: 17.4305, lng: 78.4071 },
    { name: "Secunderabad", lat: 17.4399, lng: 78.4983 },
    { name: "Charminar", lat: 17.3616, lng: 78.4747 },
    { name: "Ameerpet", lat: 17.4375, lng: 78.4483 },
    { name: "Dilsukhnagar", lat: 17.3688, lng: 78.5247 },
  ],
  Pune: [
    { name: "Koregaon Park", lat: 18.5362, lng: 73.894 },
    { name: "Shivajinagar", lat: 18.5308, lng: 73.8475 },
    { name: "Kothrud", lat: 18.5074, lng: 73.8077 },
    { name: "Viman Nagar", lat: 18.5679, lng: 73.9143 },
    { name: "Hadapsar", lat: 18.5089, lng: 73.926 },
    { name: "Baner", lat: 18.559, lng: 73.7868 },
  ],
  Chennai: [
    { name: "T. Nagar", lat: 13.0418, lng: 80.2341 },
    { name: "Adyar", lat: 13.0012, lng: 80.2565 },
    { name: "Anna Nagar", lat: 13.085, lng: 80.2101 },
    { name: "Mylapore", lat: 13.0368, lng: 80.2676 },
    { name: "Velachery", lat: 12.9815, lng: 80.218 },
    { name: "Nungambakkam", lat: 13.0569, lng: 80.2425 },
  ],
};

/** City-centre coordinates, used when a profile only names a city (e.g. eval users). */
export const CITY_CENTRES: Record<City, Locality> = {
  Bengaluru: { name: "City Centre", lat: 12.9716, lng: 77.5946 },
  Mumbai: { name: "City Centre", lat: 19.076, lng: 72.8777 },
  Delhi: { name: "City Centre", lat: 28.6139, lng: 77.209 },
  Hyderabad: { name: "City Centre", lat: 17.385, lng: 78.4867 },
  Pune: { name: "City Centre", lat: 18.5204, lng: 73.8567 },
  Chennai: { name: "City Centre", lat: 13.0827, lng: 80.2707 },
};
