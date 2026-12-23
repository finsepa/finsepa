import "server-only";

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { pickProcessEnv } from "@/lib/env/pick-process-env";
import { getSupabaseServiceRoleKey } from "@/lib/env/server";

/**
 * Durable private storage for Finsepa Rating data in production: a private Supabase Storage bucket
 * read and written only with the service-role key on the server (never public, never sent to
 * clients). Objects are gzip JSON under `v2/<relative path>.gz`, mirroring the local data dir.
 *
 * Request handlers and cron jobs pull the objects they need into a per-instance mirror under the OS
 * temp dir and run the same file-based rating code against it; writers push what they changed.
 */
export const RATING_BUCKET = "finsepa-rating";
export const RATING_OBJECT_PREFIX = "v2/";
const PREFIX = RATING_OBJECT_PREFIX;

export type RatingStorageMode = "local" | "supabase";

/** `FINSEPA_RATING_STORAGE` overrides; on Vercel the private bucket is the default. */
export function ratingStorageMode(env: NodeJS.ProcessEnv = process.env): RatingStorageMode {
  const v = env.FINSEPA_RATING_STORAGE?.trim();
  if (v === "supabase" || v === "local") return v;
  return env.VERCEL ? "supabase" : "local";
}

export function ratingMirrorDir(): string {
  return path.join(os.tmpdir(), "finsepa-rating-mirror");
}

type Creds = { url: string; key: string };

function creds(): Creds {
  const url = pickProcessEnv("NEXT" + "_" + "PUBLIC" + "_" + "SUPABASE" + "_" + "URL");
  const key = getSupabaseServiceRoleKey();
  if (!url || !key) throw new Error("rating_storage_unconfigured");
  return { url: url.replace(/\/$/, ""), key };
}

export function ratingStorageConfigured(): boolean {
  try {
    creds();
    return true;
  } catch {
    return false;
  }
}

const objectUrl = (c: Creds, rel: string) =>
  `${c.url}/storage/v1/object/${RATING_BUCKET}/${(PREFIX + rel + ".gz").split("/").map(encodeURIComponent).join("/")}`;
const headers = (c: Creds, extra: Record<string, string> = {}) => ({ Authorization: `Bearer ${c.key}`, apikey: c.key, ...extra });

export class RatingStorageError extends Error {
  constructor(op: string, status: number) {
    super(`rating_storage_${op}_${status}`);
    this.name = "RatingStorageError";
  }
}

/** Raw download: JSON text, or null when the object does not exist. Throws on any other failure. */
export async function getRatingObject(rel: string, etag?: string): Promise<{ text: string; etag: string | null } | "not_modified" | null> {
  const c = creds();
  const res = await fetch(objectUrl(c, rel), {
    headers: headers(c, etag ? { "If-None-Match": etag } : {}),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 304) return "not_modified";
  if (res.status === 404 || res.status === 400) {
    // Storage answers 400 {"statusCode":"404"} for missing objects.
    const body = await res.text().catch(() => "");
    if (res.status === 404 || /not.?found|"404"/i.test(body)) return null;
    throw new RatingStorageError("get", res.status);
  }
  if (!res.ok) throw new RatingStorageError("get", res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  return { text: gunzipSync(buf).toString("utf8"), etag: res.headers.get("etag") };
}

export async function putRatingObject(rel: string, text: string, opts: { upsert?: boolean } = {}): Promise<boolean> {
  const c = creds();
  const res = await fetch(objectUrl(c, rel), {
    method: "POST",
    headers: headers(c, {
      "Content-Type": "application/gzip",
      "x-upsert": opts.upsert === false ? "false" : "true",
      "Cache-Control": "no-store",
    }),
    body: new Uint8Array(gzipSync(Buffer.from(text, "utf8"), { level: 6 })),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.ok) return true;
  if (opts.upsert === false && (res.status === 409 || res.status === 400)) {
    const body = await res.text().catch(() => "");
    if (/duplicate|exists|409/i.test(body)) return false;
  }
  throw new RatingStorageError("put", res.status);
}

export async function deleteRatingObjects(rels: string[]): Promise<void> {
  if (!rels.length) return;
  const c = creds();
  for (let i = 0; i < rels.length; i += 500) {
    const res = await fetch(`${c.url}/storage/v1/object/${RATING_BUCKET}`, {
      method: "DELETE",
      headers: headers(c, { "Content-Type": "application/json" }),
      body: JSON.stringify({ prefixes: rels.slice(i, i + 500).map((r) => PREFIX + r + ".gz") }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new RatingStorageError("delete", res.status);
  }
}

/** Relative paths of the objects directly under `dir` (e.g. `bulk-closes`). */
export async function listRatingObjects(dir: string): Promise<string[]> {
  const c = creds();
  const out: string[] = [];
  for (let offset = 0; ; offset += 1000) {
    const res = await fetch(`${c.url}/storage/v1/object/list/${RATING_BUCKET}`, {
      method: "POST",
      headers: headers(c, { "Content-Type": "application/json" }),
      body: JSON.stringify({ prefix: `${PREFIX}${dir.replace(/\/$/, "")}/`, limit: 1000, offset, sortBy: { column: "name", order: "asc" } }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new RatingStorageError("list", res.status);
    const rows = (await res.json()) as { name: string; id: string | null }[];
    for (const r of rows) if (r.id && r.name.endsWith(".gz")) out.push(`${dir.replace(/\/$/, "")}/${r.name.slice(0, -3)}`);
    if (rows.length < 1000) break;
  }
  return out;
}

async function pool<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]!);
    }),
  );
}

/** Freshness of mirrored objects: how long a pulled copy is trusted before revalidating. */
export function ratingObjectTtlMs(rel: string): number {
  if (rel.startsWith("current/")) return 10 * 60_000;
  if (rel.startsWith("tickers/") || rel.startsWith("supplement/tickers/")) return 6 * 60 * 60_000;
  if (rel.startsWith("provider/tickers/")) return 30 * 60_000;
  if (rel.startsWith("history/")) return 60 * 60_000;
  return 2 * 60_000;
}

type Memo = { at: number; etag: string | null; missing: boolean };
const memo = new Map<string, Memo>();
const inflight = new Map<string, Promise<void>>();

/**
 * Pulled copies are backdated a day so {@link pushChangedRatingObjects} only sees files a job wrote;
 * each pull still gets a distinct mtime, which the store's caches key on.
 */
let pullSeq = 0;
function writeLocal(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.pull`;
  writeFileSync(tmp, text);
  const t = (Date.now() - 86_400_000 + (pullSeq++ % 1000)) / 1000;
  utimesSync(tmp, t, t);
  renameSync(tmp, file);
}

/**
 * Ensures the mirror holds the current copy of each object (`fresh`: revalidate regardless of TTL).
 * Missing objects are removed from the mirror; any other storage failure throws, so a job never
 * mistakes an unreadable object for an absent one.
 */
export async function pullRatingObjects(rels: readonly string[], opts: { fresh?: boolean; concurrency?: number } = {}): Promise<void> {
  const dir = ratingMirrorDir();
  const now = Date.now();
  const due = [...new Set(rels)].filter((rel) => {
    const m = memo.get(rel);
    return opts.fresh || !m || now - m.at > ratingObjectTtlMs(rel) || (!m.missing && !existsSync(path.join(dir, rel)));
  });
  await pool(due, opts.concurrency ?? 16, async (rel) => {
    const running = inflight.get(rel);
    if (running) return running;
    const task = (async () => {
      const file = path.join(dir, rel);
      const m = memo.get(rel);
      const got = await getRatingObject(rel, m && !m.missing && existsSync(file) ? (m.etag ?? undefined) : undefined);
      if (got === "not_modified") {
        memo.set(rel, { ...m!, at: Date.now() });
        return;
      }
      if (got === null) {
        rmSync(file, { force: true });
        memo.set(rel, { at: Date.now(), etag: null, missing: true });
        return;
      }
      writeLocal(file, got.text);
      memo.set(rel, { at: Date.now(), etag: got.etag, missing: false });
    })().finally(() => inflight.delete(rel));
    inflight.set(rel, task);
    return task;
  });
}

/** Pulls every object under `dir` and drops mirrored files that no longer exist remotely. */
export async function pullRatingDir(dir: string): Promise<string[]> {
  const remote = await listRatingObjects(dir);
  await pullRatingObjects(remote, { fresh: true });
  const local = path.join(ratingMirrorDir(), dir);
  const keep = new Set(remote.map((r) => path.basename(r)));
  if (existsSync(local)) for (const f of readdirSync(local)) if (f.endsWith(".json") && !keep.has(f)) rmSync(path.join(local, f), { force: true });
  return remote;
}

/** Files never pushed: logs, locks and temp files stay per instance. */
const LOCAL_ONLY = /(^|\/)\.|\.jsonl$|\.tmp$|\.pull$|\.lock$/;

/** Uploads mirrored files modified at or after `sinceMs` (the job's start). */
export async function pushChangedRatingObjects(sinceMs: number, opts: { concurrency?: number } = {}): Promise<string[]> {
  const root = ratingMirrorDir();
  const changed: string[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, f.name);
      if (f.isDirectory()) walk(abs);
      else {
        const rel = path.relative(root, abs).split(path.sep).join("/");
        if (!LOCAL_ONLY.test(rel) && rel.endsWith(".json") && statSync(abs).mtimeMs >= sinceMs) changed.push(rel);
      }
    }
  };
  walk(root);
  await pushRatingFiles(changed, root, opts);
  return changed;
}

/** Uploads the given relative paths from `root` (seed / sync scripts and writers). */
export async function pushRatingFiles(rels: readonly string[], root: string, opts: { concurrency?: number } = {}): Promise<void> {
  await pool(rels, opts.concurrency ?? 16, async (rel) => {
    await putRatingObject(rel, readFileSync(path.join(root, rel), "utf8"));
    memo.set(rel, { at: Date.now(), etag: null, missing: false });
  });
}

/**
 * Cross-instance job lock: an object created only if absent. A holder older than `staleMs` is
 * treated as crashed and replaced. Returns a release function, or null while another run holds it.
 */
export async function acquireRatingStorageLock(name: string, staleMs: number, now = new Date()): Promise<(() => Promise<void>) | null> {
  const rel = `locks/${name}.json`;
  const body = JSON.stringify({ at: now.toISOString(), host: process.env.VERCEL_REGION ?? os.hostname() });
  if (!(await putRatingObject(rel, body, { upsert: false }))) {
    const held = await getRatingObject(rel);
    const at = held && held !== "not_modified" ? Date.parse((JSON.parse(held.text) as { at: string }).at) : 0;
    if (now.getTime() - at < staleMs) return null;
    await deleteRatingObjects([rel]);
    if (!(await putRatingObject(rel, body, { upsert: false }))) return null;
  }
  return async () => {
    await deleteRatingObjects([rel]).catch(() => undefined);
  };
}

/** Which environment runs the scheduled rating jobs (so dev and production never both spend). */
export type RatingWriter = { writer: "production" | "local"; since: string };

export async function loadRatingWriter(): Promise<RatingWriter | null> {
  const got = await getRatingObject("control/writer.json");
  if (!got || got === "not_modified") return null;
  try {
    return JSON.parse(got.text) as RatingWriter;
  } catch {
    return null;
  }
}
