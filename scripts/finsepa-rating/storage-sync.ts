/**
 * Private production storage for Finsepa Rating (Supabase Storage, service role, server-only).
 *
 *   seed    Create the private bucket if missing, build `index/ratings.json` from the local data dir,
 *           upload every object the rating code reads (no logs, locks or research inputs).
 *   verify  Compare remote object counts with local, round-trip a random sample, check the bucket
 *           is private and that unauthenticated access is refused.
 *   writer  `writer production|local`: which environment runs the scheduled jobs.
 *   pull    Copy remote state (overlays, manifests, index, state, Preview records) into the local
 *           data dir, so local dev follows production without spending provider credits.
 *
 *   NODE_OPTIONS="--require ./tmp/stub-server-only.cjs" npx tsx --env-file=.env.local \
 *     scripts/finsepa-rating/storage-sync.ts <seed|verify|writer|pull> [...]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  RATING_BUCKET,
  RATING_OBJECT_PREFIX,
  getRatingObject,
  listRatingObjects,
  pushRatingFiles,
  putRatingObject,
} from "@/lib/finsepa-rating/object-store.server";
import { isArchiveStaleAt } from "@/lib/finsepa-rating/stale-fallback";
import {
  computeRatingTail,
  isTailStale,
  listArchiveTickers,
  listRatingTickers,
  loadRatingOverlay,
  loadRatingRecord,
  ratingDataDir,
  tailToIndexRow,
  writeRatingIndex,
  type RatingIndex,
} from "@/lib/finsepa-rating/store.server";

const root = ratingDataDir();
const FILES = [
  "manifest.json",
  "universe.json",
  "refresh-state.json",
  "refresh-exemptions.json",
  "index/ratings.json",
  "provider/manifest.json",
  "provider/state.json",
  "provider/requests.json",
  "provider/xsection.json",
  "provider/shared-series.json",
  "supplement/manifest.json",
  "bulk/otc-published.json",
];
const DIRS = ["tickers", "current", "history", "bulk-closes", "provider/tickers", "supplement/tickers"];

const env = () => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!.replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  return { url, key, h: { Authorization: `Bearer ${key}`, apikey: key, "Content-Type": "application/json" } };
};

function localObjects(): string[] {
  const out = FILES.filter((f) => existsSync(path.join(root, f)));
  for (const d of DIRS) {
    const abs = path.join(root, d);
    if (!existsSync(abs)) continue;
    for (const f of readdirSync(abs)) if (/^[A-Za-z0-9._-]+\.json$/.test(f)) out.push(`${d}/${f}`);
  }
  return out;
}

async function ensureBucket() {
  const { url, h } = env();
  const got = await fetch(`${url}/storage/v1/bucket/${RATING_BUCKET}`, { headers: h });
  if (got.ok) {
    const b = (await got.json()) as { public: boolean };
    if (b.public) throw new Error("bucket is public — refusing to use it");
    return "exists";
  }
  const res = await fetch(`${url}/storage/v1/bucket`, {
    method: "POST",
    headers: h,
    body: JSON.stringify({ id: RATING_BUCKET, name: RATING_BUCKET, public: false, file_size_limit: 20 * 1024 * 1024, allowed_mime_types: ["application/gzip"] }),
  });
  if (!res.ok) throw new Error(`create bucket ${res.status}`);
  return "created";
}

function buildIndex(): { index: RatingIndex; staleMismatch: string[] } {
  const tickers: RatingIndex["tickers"] = {};
  for (const t of listRatingTickers()) {
    const tail = computeRatingTail(t);
    if (tail) tickers[t] = tailToIndexRow(tail);
  }
  // The index-based staleness rule must agree with the record-based one for every archive member.
  const staleMismatch: string[] = [];
  for (const t of listArchiveTickers()) {
    const r = loadRatingRecord(t)!;
    const tail = computeRatingTail(t)!;
    const last = loadRatingOverlay(t)?.dates.at(-1) ?? r.dates.at(-1)!;
    const byRecord = isArchiveStaleAt(r, last > r.dates.at(-1)! ? last : r.dates.at(-1)!);
    if (byRecord !== isTailStale(tail)) staleMismatch.push(t);
  }
  return { index: { version: 1, builtAt: new Date().toISOString(), tickers }, staleMismatch };
}

async function seed() {
  const bucket = await ensureBucket();
  const { index, staleMismatch } = buildIndex();
  if (staleMismatch.length) throw new Error(`stale rule mismatch: ${staleMismatch.join(",")}`);
  writeRatingIndex(index);
  const objects = localObjects();
  const t0 = Date.now();
  let done = 0;
  for (let i = 0; i < objects.length; i += 400) {
    const batch = objects.slice(i, i + 400);
    await pushRatingFiles(batch, root, { concurrency: 24 });
    done += batch.length;
    process.stderr.write(`\rseeded ${done}/${objects.length}`);
  }
  process.stderr.write("\n");
  console.log(JSON.stringify({ bucket, indexed: Object.keys(index.tickers).length, objects: objects.length, seconds: Math.round((Date.now() - t0) / 1000) }));
}

async function verify(sample = 40) {
  const { url, key, h } = env();
  const local = localObjects();
  const byDir: Record<string, { local: number; remote: number }> = {};
  for (const d of DIRS) {
    const remote = await listRatingObjects(d);
    byDir[d] = { local: local.filter((r) => r.startsWith(`${d}/`) && r.split("/").length === d.split("/").length + 1).length, remote: remote.length };
  }
  const files: Record<string, boolean> = {};
  for (const f of FILES) if (existsSync(path.join(root, f))) files[f] = (await getRatingObject(f)) != null;
  // Round-trip sample: remote JSON equals local JSON.
  const picks = Array.from({ length: sample }, () => local[Math.floor(Math.random() * local.length)]!);
  let equal = 0;
  const diff: string[] = [];
  for (const rel of picks) {
    const got = await getRatingObject(rel);
    const same = got && got !== "not_modified" && JSON.stringify(JSON.parse(got.text)) === JSON.stringify(JSON.parse(readFileSync(path.join(root, rel), "utf8")));
    if (same) equal++;
    else diff.push(rel);
  }
  const bucket = (await (await fetch(`${url}/storage/v1/bucket/${RATING_BUCKET}`, { headers: h })).json()) as { public: boolean };
  const probe = `${RATING_OBJECT_PREFIX}manifest.json.gz`;
  const publicUrl = await fetch(`${url}/storage/v1/object/public/${RATING_BUCKET}/${probe}`);
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
  const anonGet = await fetch(`${url}/storage/v1/object/authenticated/${RATING_BUCKET}/${probe}`, { headers: { apikey: anon, Authorization: `Bearer ${anon}` } });
  const anonList = await fetch(`${url}/storage/v1/object/list/${RATING_BUCKET}`, {
    method: "POST",
    headers: { apikey: anon, Authorization: `Bearer ${anon}`, "Content-Type": "application/json" },
    body: JSON.stringify({ prefix: RATING_OBJECT_PREFIX, limit: 5 }),
  });
  const anonListed = anonList.ok ? ((await anonList.json()) as unknown[]).length : 0;
  // Publishable key too: a broad project-wide read policy must not reach this bucket.
  const pub = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
  const pubGet = pub ? await fetch(`${url}/storage/v1/object/authenticated/${RATING_BUCKET}/${probe}`, { headers: { apikey: pub } }) : null;
  const clientRefused = !publicUrl.ok && !anonGet.ok && anonListed === 0 && !pubGet?.ok;
  if (!clientRefused || bucket.public) process.exitCode = 1;
  void key;
  console.log(
    JSON.stringify(
      {
        byDir,
        files,
        sample: { checked: picks.length, equal, diff },
        bucketPublic: bucket.public,
        unauthenticated: { publicUrlStatus: publicUrl.status, anonKeyGetStatus: anonGet.status, anonKeyListed: anonListed, publishableGetStatus: pubGet?.status ?? null, clientRefused },
        writer: await getRatingObject("control/writer.json").then((g) => (g && g !== "not_modified" ? JSON.parse(g.text) : null)),
      },
      null,
      1,
    ),
  );
}

async function setWriter(writer: string) {
  if (writer !== "production" && writer !== "local") throw new Error("writer must be production|local");
  await putRatingObject("control/writer.json", JSON.stringify({ writer, since: new Date().toISOString() }));
  console.log(JSON.stringify({ writer }));
}

async function pull() {
  const rels = [...FILES];
  for (const d of ["current", "history", "bulk-closes", "provider/tickers"]) rels.push(...(await listRatingObjects(d)));
  let written = 0;
  for (let i = 0; i < rels.length; i += 24) {
    await Promise.all(
      rels.slice(i, i + 24).map(async (rel) => {
        const got = await getRatingObject(rel);
        if (!got || got === "not_modified") return;
        const file = path.join(root, rel);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(`${file}.sync`, got.text);
        renameSync(`${file}.sync`, file);
        written++;
      }),
    );
  }
  console.log(JSON.stringify({ pulled: written }));
}

const [cmd, arg] = process.argv.slice(2);
const run = cmd === "seed" ? seed() : cmd === "verify" ? verify(Number(arg) || 40) : cmd === "writer" ? setWriter(arg ?? "") : cmd === "pull" ? pull() : Promise.reject(new Error("usage: seed|verify|writer|pull"));
run.catch((e) => {
  console.error(e instanceof Error ? e.message : "failed");
  process.exit(1);
});
