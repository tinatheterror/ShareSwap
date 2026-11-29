import { pool } from "@workspace/db";
import { deleteFromStorage, listPublicImages, type StoredImage } from "./storage";

// A photo is uploaded before the save that attaches it is known to succeed (a failed save, a warning the owner cancelled, a form closed
// halfway), so some files end up attached to nothing. This is the daily sweep for them: a public image older than 24 hours that no
// column anywhere in the database mentions is deleted. A file under 24 hours old is never touched (its save may still be coming).
//
// "Attached to nothing" is checked against EVERY text, text[] and json column in the public schema, not a list of known photo columns, so
// a profile photo, a dispute photo or any column added later is protected without this file knowing about it. If that scan fails
// for any reason, nothing is deleted.

export const ORPHAN_PHOTO_MIN_AGE_MS = 24 * 3_600_000;
/** A run deletes at most this many files (the oldest first); the rest wait for the next day. A bug can never empty the bucket in one go. */
export const ORPHAN_PHOTO_MAX_DELETIONS = 500;
const CHUNK = 200;

type Query = (text: string, params?: unknown[]) => Promise<{ rows: any[] }>;

const quote = (identifier: string) => `"${identifier.replace(/"/g, '""')}"`;
const likeEscape = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

interface Column { table: string; column: string; kind: "text" | "array" | "json" }

async function candidateColumns(query: Query): Promise<Column[]> {
  const { rows } = await query(
    `SELECT c.table_name, c.column_name, c.data_type, c.udt_name
       FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = 'public'
        AND (c.data_type IN ('text', 'character varying', 'json', 'jsonb') OR (c.data_type = 'ARRAY' AND c.udt_name IN ('_text', '_varchar')))`,
  );
  return rows.map((r) => ({
    table: r.table_name,
    column: r.column_name,
    kind: r.data_type === "ARRAY" ? "array" : r.data_type === "json" || r.data_type === "jsonb" ? "json" : "text",
  }));
}

/** Which of these image URLs does any column in the database mention? Throws if the scan cannot be completed. */
export async function referencedImageUrls(urls: string[], query: Query = (text, params) => pool.query(text, params)): Promise<Set<string>> {
  const found = new Set<string>();
  if (urls.length === 0) return found;
  const columns = await candidateColumns(query);
  for (let i = 0; i < urls.length; i += CHUNK) {
    const chunk = urls.slice(i, i + CHUNK);
    const patterns = chunk.map((url) => `%${likeEscape(url)}%`);
    for (const { table, column, kind } of columns) {
      const t = quote(table);
      const c = quote(column);
      let rows: any[];
      if (kind === "array") {
        rows = (await query(`SELECT DISTINCT unnest(${c}) AS v FROM ${t} WHERE ${c} && $1::text[]`, [chunk])).rows;
      } else if (kind === "json") {
        rows = (await query(`SELECT ${c}::text AS v FROM ${t} WHERE ${c}::text LIKE ANY($1::text[])`, [patterns])).rows;
      } else {
        rows = (await query(`SELECT ${c} AS v FROM ${t} WHERE ${c} LIKE ANY($1::text[])`, [patterns])).rows;
      }
      for (const row of rows) {
        const value = typeof row.v === "string" ? row.v : "";
        for (const url of chunk) if (value.includes(url)) found.add(url);
      }
    }
  }
  return found;
}

export interface OrphanPhotoDeps {
  list: () => Promise<StoredImage[]>;
  remove: (url: string) => Promise<void>;
  referenced: (urls: string[]) => Promise<Set<string>>;
}

const defaultDeps: OrphanPhotoDeps = {
  list: listPublicImages,
  remove: deleteFromStorage,
  referenced: (urls) => referencedImageUrls(urls),
};

export interface OrphanPhotoResult {
  listed: number;
  old: number;
  orphans: number;
  deleted: number;
  failed: number;
  /** Orphans left for the next run because of the per-run limit. */
  deferred: number;
}

export async function cleanupOrphanPhotos(options: { dryRun: boolean; now?: Date; deps?: Partial<OrphanPhotoDeps>; log?: (line: string) => void }): Promise<OrphanPhotoResult> {
  const deps = { ...defaultDeps, ...options.deps };
  const log = options.log ?? console.log;
  const cutoff = (options.now ?? new Date()).getTime() - ORPHAN_PHOTO_MIN_AGE_MS;

  const all = await deps.list();
  const old = all.filter((image) => image.uploadedAt <= cutoff).sort((a, b) => a.uploadedAt - b.uploadedAt);
  const result: OrphanPhotoResult = { listed: all.length, old: old.length, orphans: 0, deleted: 0, failed: 0, deferred: 0 };
  if (old.length === 0) return result;

  // If the scan throws, nothing is deleted: the caller records the failure.
  const referenced = await deps.referenced(old.map((image) => image.url));
  const orphans = old.filter((image) => !referenced.has(image.url));
  result.orphans = orphans.length;
  const batch = orphans.slice(0, ORPHAN_PHOTO_MAX_DELETIONS);
  result.deferred = orphans.length - batch.length;

  if (options.dryRun) {
    for (const image of batch) log(`[orphan-photos] would delete ${image.url}`);
    return result;
  }
  for (const image of batch) {
    try {
      await deps.remove(image.url);
      result.deleted += 1;
    } catch (error) {
      result.failed += 1;
      log(`[orphan-photos] could not delete ${image.url}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return result;
}
