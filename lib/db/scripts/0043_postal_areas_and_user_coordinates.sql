-- Location is a Canadian postal area (the first three characters of a postal code), looked up in our own table instead of an outside geocoder.
-- postal_areas holds the areas (seeded by 0044); users keep the centre point of their area so nearby searches need no lookup. Idempotent.
CREATE TABLE IF NOT EXISTS "postal_areas" (
  "fsa" varchar(3) PRIMARY KEY,
  "name" text NOT NULL,
  "province" varchar(2) NOT NULL,
  "latitude" numeric(10, 6) NOT NULL,
  "longitude" numeric(10, 6) NOT NULL
);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "default_latitude" numeric(10, 6);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "default_longitude" numeric(10, 6);
