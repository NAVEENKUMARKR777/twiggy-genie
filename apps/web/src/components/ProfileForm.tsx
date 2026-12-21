"use client";

import type { Allergen, Diet, ProfileView } from "@twiggy/shared";
import { LoaderCircle, MapPin } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { toast } from "sonner";
import { useMeta } from "@/lib/auth";
import { cx } from "@/lib/format";

export interface ProfileFields {
  name: string;
  city: string;
  locality: string;
  address_line: string;
  lat: number | null;
  lng: number | null;
  diet: Diet;
  allergens: Allergen[];
  avoid: string;
  default_budget: string;
}

export function fieldsFrom(user?: ProfileView | null): ProfileFields {
  return {
    name: user?.name ?? "",
    city: user?.city ?? "Bengaluru",
    locality: user?.locality ?? "",
    address_line: user?.address_line ?? "",
    lat: null,
    lng: null,
    diet: user?.diet ?? "veg",
    allergens: user?.allergens ?? [],
    avoid: user?.avoid_keywords.join(", ") ?? "",
    default_budget: user?.default_budget != null ? String(user.default_budget) : "",
  };
}

/** The body the API expects for signup and PATCH /api/me. */
export function profileBody(f: ProfileFields) {
  return {
    name: f.name,
    city: f.city,
    locality: f.locality || undefined,
    address_line: f.address_line || undefined,
    ...(f.lat !== null && f.lng !== null ? { lat: f.lat, lng: f.lng } : {}),
    diet: f.diet,
    allergens: f.allergens,
    avoid: f.avoid,
    default_budget: f.default_budget.trim() ? Number(f.default_budget) : null,
  };
}

export function ProfileForm({
  initial,
  submitLabel,
  busy,
  onSubmit,
  children,
}: {
  initial: ProfileFields;
  submitLabel: string;
  busy?: boolean;
  onSubmit(fields: ProfileFields): void;
  children?: ReactNode;
}) {
  const meta = useMeta();
  const [f, setF] = useState(initial);
  const [locating, setLocating] = useState(false);
  const set = <K extends keyof ProfileFields>(key: K, value: ProfileFields[K]) =>
    setF((prev) => ({ ...prev, [key]: value }));
  const localities = meta.data?.localities[f.city] ?? [];

  function locate() {
    if (!navigator.geolocation) return toast.error("Location is not available in this browser.");
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setF((prev) => ({
          ...prev,
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          locality: prev.locality || "Current location",
        }));
        setLocating(false);
        toast.success("Using your current location for delivery times.");
      },
      () => {
        setLocating(false);
        toast.error("Couldn't get your location. Pick a locality instead.");
      },
      { timeout: 10_000 },
    );
  }

  return (
    <form
      className="space-y-5"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit(f);
      }}
    >
      {children}
      <div>
        <label className="label" htmlFor="name">
          Name
        </label>
        <input
          id="name"
          required
          maxLength={60}
          className="input"
          value={f.name}
          onChange={(e) => set("name", e.target.value)}
        />
      </div>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-semibold text-stone-900">Delivery address</legend>
        <div>
          <label className="label" htmlFor="city">
            City
          </label>
          <select
            id="city"
            className="input"
            value={f.city}
            onChange={(e) =>
              setF((prev) => ({ ...prev, city: e.target.value, locality: "", lat: null, lng: null }))
            }
          >
            {(meta.data?.cities ?? [f.city]).map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="locality">
            Area
          </label>
          <div className="flex gap-2">
            <select
              id="locality"
              className="input"
              value={localities.some((l) => l.name === f.locality) ? f.locality : ""}
              onChange={(e) => setF((prev) => ({ ...prev, locality: e.target.value, lat: null, lng: null }))}
            >
              <option value="">{f.lat !== null ? "Current location" : "Choose an area"}</option>
              {localities.map((l) => (
                <option key={l.name}>{l.name}</option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-secondary shrink-0 px-3"
              onClick={locate}
              title="Use my location"
              aria-label="Use my location"
            >
              {locating ? <LoaderCircle className="size-4 animate-spin" /> : <MapPin className="size-4" />}
            </button>
          </div>
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="address">
            Address line
          </label>
          <input
            id="address"
            maxLength={160}
            className="input"
            placeholder="Flat, street, landmark"
            value={f.address_line}
            onChange={(e) => set("address_line", e.target.value)}
          />
        </div>
      </fieldset>

      <fieldset>
        <legend className="mb-2 text-sm font-semibold text-stone-900">Diet</legend>
        <div className="flex flex-wrap gap-2">
          {(meta.data?.diets ?? []).map((d) => (
            <label
              key={d.value}
              className={cx(
                "cursor-pointer rounded-full border px-3 py-1.5 text-sm",
                f.diet === d.value
                  ? "border-brand-500 bg-brand-50 text-brand-800"
                  : "border-stone-300 bg-white text-stone-700",
              )}
            >
              <input
                type="radio"
                name="diet"
                className="sr-only"
                checked={f.diet === d.value}
                onChange={() => set("diet", d.value)}
              />
              {d.label}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className="mb-2 text-sm font-semibold text-stone-900">Allergies</legend>
        <p className="mb-2 text-xs text-stone-500">
          Genie and every connected assistant will never add these. The server enforces it.
        </p>
        <div className="flex flex-wrap gap-2">
          {(meta.data?.allergens ?? []).map((a) => {
            const on = f.allergens.includes(a.value);
            return (
              <label
                key={a.value}
                className={cx(
                  "cursor-pointer rounded-full border px-3 py-1.5 text-sm",
                  on ? "border-red-400 bg-red-50 text-red-800" : "border-stone-300 bg-white text-stone-700",
                )}
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={on}
                  onChange={() =>
                    set(
                      "allergens",
                      on ? f.allergens.filter((x) => x !== a.value) : [...f.allergens, a.value],
                    )
                  }
                />
                {a.label}
              </label>
            );
          })}
        </div>
        <div className="mt-3">
          <label className="label" htmlFor="avoid">
            Anything else to avoid{" "}
            <span className="font-normal text-stone-500">(comma-separated, e.g. mushroom, fish)</span>
          </label>
          <input
            id="avoid"
            maxLength={200}
            className="input"
            value={f.avoid}
            onChange={(e) => set("avoid", e.target.value)}
          />
        </div>
      </fieldset>

      <div>
        <label className="label" htmlFor="budget">
          Usual budget per order <span className="font-normal text-stone-500">(₹, optional)</span>
        </label>
        <input
          id="budget"
          type="number"
          min={50}
          max={100000}
          inputMode="numeric"
          className="input sm:w-48"
          value={f.default_budget}
          onChange={(e) => set("default_budget", e.target.value)}
        />
      </div>

      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy && <LoaderCircle className="size-4 animate-spin" />}
        {submitLabel}
      </button>
    </form>
  );
}
