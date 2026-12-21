import {
  type Allergen,
  CITIES,
  CITY_CENTRES,
  type City,
  DIETS,
  type Diet,
  LOCALITIES,
  type ProfileView,
} from "@twiggy/shared";
import bcrypt from "bcryptjs";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type { Db } from "../db/client";
import { authTokens, profiles, users } from "../db/schema";
import { mergeConstraints, type SafetyConstraints } from "../domain/diet";
import { newToken, sha256, type TokenKind } from "../domain/ids";
import { cleanDisplayText } from "../domain/injection";
import { normalizeAllergens, normalizeCity, normalizeDiet } from "../domain/normalize";
import { normalizeText } from "../domain/text";
import { AppError, badRequest } from "../lib/errors";

export interface Profile {
  diet: Diet;
  allergens: Allergen[];
  avoidKeywords: string[];
  city: City;
  locality: string;
  addressLine: string;
  lat: number;
  lng: number;
  defaultBudget: number | null;
}

export interface UserContext {
  id: string;
  name: string;
  email: string | null;
  isEval: boolean;
  isDemo: boolean;
  profile: Profile;
  token: { id: string; kind: TokenKind };
}

export const TOKEN_TTL_DAYS: Record<TokenKind, number> = { web: 30, mcp: 90, eval: 30 };

// ---------------------------------------------------------------- profile input

/** Loosely-typed profile fields as they arrive from forms, the eval endpoint or MCP clients. */
export interface ProfileInput {
  name?: unknown;
  diet?: unknown;
  allergens?: unknown;
  avoid?: unknown;
  city?: unknown;
  locality?: unknown;
  address?: unknown;
  address_line?: unknown;
  lat?: unknown;
  lng?: unknown;
  budget?: unknown;
  default_budget?: unknown;
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const cleaned = value.replace(/[₹,\s]|rs\.?|inr/gi, "");
    if (cleaned === "") return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function cleanAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value
    .replace(/<[^>]*>/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return v ? v.slice(0, 160) : null;
}

/**
 * Builds a complete profile from loose input. `base` supplies values for fields the input leaves
 * out (used for partial updates). Throws VALIDATION_ERROR for values that cannot be understood.
 */
export function buildProfile(input: ProfileInput, base?: Profile): Profile {
  const problems: string[] = [];

  let diet: Diet = base?.diet ?? "nonveg";
  const impliedAllergens: Allergen[] = [];
  const impliedKeywords: string[] = [];
  if (input.diet !== undefined && input.diet !== null && input.diet !== "") {
    const d = normalizeDiet(input.diet);
    if (!d) problems.push(`diet must be one of ${DIETS.join(", ")} (got "${String(input.diet)}")`);
    else {
      diet = d.diet;
      impliedAllergens.push(...d.impliedAllergens);
      impliedKeywords.push(...d.impliedKeywords);
    }
  }

  let allergens = base?.allergens ?? [];
  let avoidKeywords = base?.avoidKeywords ?? [];
  if (input.allergens !== undefined || input.avoid !== undefined || impliedAllergens.length) {
    const a =
      input.allergens !== undefined ? normalizeAllergens(input.allergens) : { allergens, keywords: [] };
    const extra = normalizeAllergens(input.avoid ?? []);
    allergens = [...new Set([...a.allergens, ...extra.allergens, ...impliedAllergens])];
    const keywordBase = input.allergens !== undefined ? [] : avoidKeywords;
    avoidKeywords = [
      ...new Set([...keywordBase, ...a.keywords, ...extra.keywords, ...impliedKeywords]),
    ].slice(0, 20);
  }

  let city: City = base?.city ?? "Bengaluru";
  let cityChanged = false;
  if (input.city !== undefined && input.city !== null && input.city !== "") {
    const c = normalizeCity(input.city);
    if (!c) problems.push(`city must be one of ${CITIES.join(", ")} (got "${String(input.city)}")`);
    else {
      cityChanged = c !== base?.city;
      city = c;
    }
  }

  // Location: explicit coordinates, else a known locality, else the city centre.
  let locality = cityChanged ? "" : (base?.locality ?? "");
  let lat = cityChanged ? Number.NaN : (base?.lat ?? Number.NaN);
  let lng = cityChanged ? Number.NaN : (base?.lng ?? Number.NaN);
  if (typeof input.locality === "string" && input.locality.trim()) {
    const wanted = normalizeText(input.locality);
    const preset = LOCALITIES[city].find((l) => normalizeText(l.name) === wanted);
    if (preset) {
      locality = preset.name;
      lat = preset.lat;
      lng = preset.lng;
    } else {
      locality = cleanDisplayText(input.locality, 60);
    }
  }
  const inLat = toNumber(input.lat);
  const inLng = toNumber(input.lng);
  if (inLat !== null && inLng !== null) {
    if (Math.abs(inLat) <= 90 && Math.abs(inLng) <= 180) {
      lat = inLat;
      lng = inLng;
    } else problems.push("lat/lng are out of range");
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    lat = CITY_CENTRES[city].lat;
    lng = CITY_CENTRES[city].lng;
    if (!locality) locality = CITY_CENTRES[city].name;
  }
  if (!locality) locality = "Home";

  const address = cleanAddress(input.address_line) ?? cleanAddress(input.address);
  const addressLine = address ?? (cityChanged || !base ? `${locality}, ${city}` : base.addressLine);

  let defaultBudget = base?.defaultBudget ?? null;
  const budgetRaw = input.default_budget !== undefined ? input.default_budget : input.budget;
  if (budgetRaw !== undefined) {
    if (budgetRaw === null || budgetRaw === "") defaultBudget = null;
    else {
      const b = toNumber(budgetRaw);
      if (b === null || b < 0) problems.push("budget must be a positive number of rupees");
      else defaultBudget = b === 0 ? null : Math.round(b);
    }
  }

  if (problems.length) {
    throw badRequest("VALIDATION_ERROR", problems.join("; "), {
      supported: { diets: DIETS, cities: CITIES },
    });
  }
  return { diet, allergens, avoidKeywords, city, locality, addressLine, lat, lng, defaultBudget };
}

export function safetyConstraintsOf(profile: Profile): SafetyConstraints {
  return { diet: profile.diet, allergens: profile.allergens, keywords: profile.avoidKeywords };
}

/** Profile constraints tightened by anything stated for this request. */
export function eaterConstraints(
  profile: Profile,
  extra?: { diet?: Diet | null; avoid_allergens?: Allergen[] | null; avoid_keywords?: string[] | null },
): SafetyConstraints {
  return mergeConstraints(safetyConstraintsOf(profile), {
    diet: extra?.diet ?? null,
    allergens: extra?.avoid_allergens ?? null,
    keywords: extra?.avoid_keywords ?? null,
  });
}

export function toProfileView(user: Omit<UserContext, "token">): ProfileView {
  const p = user.profile;
  return {
    user_id: user.id,
    email: user.email,
    name: user.name,
    diet: p.diet,
    allergens: p.allergens,
    avoid_keywords: p.avoidKeywords,
    city: p.city,
    locality: p.locality,
    address_line: p.addressLine,
    lat: p.lat,
    lng: p.lng,
    default_budget: p.defaultBudget,
    is_eval: user.isEval,
  };
}

// ---------------------------------------------------------------- users

export async function createUser(
  db: Db,
  args: {
    name: string;
    email?: string | null;
    password?: string | null;
    isEval?: boolean;
    isDemo?: boolean;
    profile: Profile;
  },
): Promise<string> {
  const passwordHash = args.password ? await bcrypt.hash(args.password, 10) : null;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(users)
      .values({
        name: cleanDisplayText(args.name, 60),
        email: args.email ? args.email.trim().toLowerCase() : null,
        passwordHash,
        isEval: args.isEval ?? false,
        isDemo: args.isDemo ?? false,
      })
      .returning({ id: users.id });
    const userId = row!.id;
    await tx.insert(profiles).values({ userId, ...args.profile });
    return userId;
  });
}

export async function findUserByEmail(db: Db, email: string) {
  const [row] = await db.select().from(users).where(eq(users.email, email.trim().toLowerCase())).limit(1);
  return row ?? null;
}

export async function verifyPassword(hash: string | null, password: string): Promise<boolean> {
  if (!hash) return false;
  return bcrypt.compare(password, hash);
}

export async function updateProfile(db: Db, userId: string, profile: Profile, name?: string): Promise<void> {
  await db
    .update(profiles)
    .set({ ...profile, updatedAt: new Date() })
    .where(eq(profiles.userId, userId));
  if (name) {
    await db
      .update(users)
      .set({ name: cleanDisplayText(name, 60) })
      .where(eq(users.id, userId));
  }
}

function rowToProfile(p: typeof profiles.$inferSelect): Profile {
  return {
    diet: p.diet as Diet,
    allergens: p.allergens as Allergen[],
    avoidKeywords: p.avoidKeywords,
    city: p.city as City,
    locality: p.locality,
    addressLine: p.addressLine,
    lat: p.lat,
    lng: p.lng,
    defaultBudget: p.defaultBudget,
  };
}

export async function loadUser(db: Db, userId: string): Promise<Omit<UserContext, "token"> | null> {
  const [row] = await db
    .select({ user: users, profile: profiles })
    .from(users)
    .innerJoin(profiles, eq(profiles.userId, users.id))
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) return null;
  return {
    id: row.user.id,
    name: row.user.name,
    email: row.user.email,
    isEval: row.user.isEval,
    isDemo: row.user.isDemo,
    profile: rowToProfile(row.profile),
  };
}

// ---------------------------------------------------------------- tokens

export async function issueToken(
  db: Db,
  userId: string,
  kind: TokenKind,
  now: Date,
  opts: { label?: string | null; ttlDays?: number } = {},
): Promise<{ token: string; id: string; expiresAt: Date }> {
  const token = newToken(kind);
  const ttlDays = opts.ttlDays ?? TOKEN_TTL_DAYS[kind];
  const expiresAt = new Date(now.getTime() + ttlDays * 86_400_000);
  const [row] = await db
    .insert(authTokens)
    .values({
      userId,
      tokenHash: sha256(token),
      kind,
      label: opts.label ? cleanDisplayText(opts.label, 40) : null,
      displayPrefix: `${token.slice(0, 11)}…`,
      expiresAt,
    })
    .returning({ id: authTokens.id });
  return { token, id: row!.id, expiresAt };
}

/** Resolves a bearer token to its user. Returns null for unknown, revoked or expired tokens. */
export async function authenticateToken(db: Db, rawToken: string, now: Date): Promise<UserContext | null> {
  const token = rawToken.trim();
  if (!/^tg_(web|mcp|eval)_[A-Za-z0-9]{20,64}$/.test(token)) return null;
  const [row] = await db
    .select({ token: authTokens, user: users, profile: profiles })
    .from(authTokens)
    .innerJoin(users, eq(users.id, authTokens.userId))
    .innerJoin(profiles, eq(profiles.userId, users.id))
    .where(
      and(
        eq(authTokens.tokenHash, sha256(token)),
        isNull(authTokens.revokedAt),
        gt(authTokens.expiresAt, now),
      ),
    )
    .limit(1);
  if (!row) return null;

  const lastUsed = row.token.lastUsedAt?.getTime() ?? 0;
  if (now.getTime() - lastUsed > 5 * 60_000) {
    // Best effort; never block a request on this bookkeeping write.
    db.update(authTokens)
      .set({ lastUsedAt: now })
      .where(eq(authTokens.id, row.token.id))
      .catch(() => {});
  }
  return {
    id: row.user.id,
    name: row.user.name,
    email: row.user.email,
    isEval: row.user.isEval,
    isDemo: row.user.isDemo,
    profile: rowToProfile(row.profile),
    token: { id: row.token.id, kind: row.token.kind as TokenKind },
  };
}

export async function listTokens(db: Db, userId: string, kind: TokenKind) {
  return db
    .select({
      id: authTokens.id,
      label: authTokens.label,
      display_prefix: authTokens.displayPrefix,
      created_at: authTokens.createdAt,
      expires_at: authTokens.expiresAt,
      last_used_at: authTokens.lastUsedAt,
      revoked_at: authTokens.revokedAt,
    })
    .from(authTokens)
    .where(and(eq(authTokens.userId, userId), eq(authTokens.kind, kind)))
    .orderBy(desc(authTokens.createdAt));
}

export async function revokeToken(db: Db, userId: string, tokenId: string, now: Date): Promise<boolean> {
  const rows = await db
    .update(authTokens)
    .set({ revokedAt: now })
    .where(and(eq(authTokens.id, tokenId), eq(authTokens.userId, userId), isNull(authTokens.revokedAt)))
    .returning({ id: authTokens.id });
  return rows.length > 0;
}

export function assertPassword(password: unknown): string {
  if (typeof password !== "string" || password.length < 8 || password.length > 200) {
    throw new AppError("VALIDATION_ERROR", "Password must be 8–200 characters.", 400);
  }
  return password;
}

export function assertEmail(email: unknown): string {
  if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || email.length > 200) {
    throw new AppError("VALIDATION_ERROR", "Enter a valid email address.", 400);
  }
  return email.trim().toLowerCase();
}
