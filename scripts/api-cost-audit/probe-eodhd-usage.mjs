#!/usr/bin/env node
/**
 * Phase 2.6.2 — diagnose EODHD /api/user 401 without printing secrets.
 *
 * Loads .env.local / .env the same way Next does for local scripts.
 * Distinguishes: missing key, wrong env var name, usage-endpoint 401 vs live-data OK.
 *
 * Usage: node scripts/api-cost-audit/probe-eodhd-usage.mjs
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  const text = readFileSync(path, "utf8");
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i < 1) continue;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    if (process.env[k] == null || process.env[k] === "") process.env[k] = v;
  }
}

const root = resolve(import.meta.dirname, "../..");
loadEnvFile(resolve(root, ".env.local"));
loadEnvFile(resolve(root, ".env"));

const keyCandidates = {
  EODHD_API_KEY: process.env.EODHD_API_KEY?.trim() || null,
  EODHD_TOKEN: process.env.EODHD_TOKEN?.trim() || null,
  EOD_API_KEY: process.env.EOD_API_KEY?.trim() || null,
};

const present = Object.fromEntries(
  Object.entries(keyCandidates).map(([k, v]) => [k, Boolean(v)]),
);

const primary = keyCandidates.EODHD_API_KEY;
const result = {
  kind: "eodhd_usage_probe",
  envVarPresent: present,
  primaryKeyPresent: Boolean(primary),
  primaryKeyLength: primary ? primary.length : 0,
  usageEndpoint: null,
  liveDataEndpoint: null,
  diagnosis: null,
};

async function hit(url, label) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    let jsonOk = false;
    try {
      JSON.parse(text);
      jsonOk = true;
    } catch {
      jsonOk = false;
    }
    return {
      label,
      httpStatus: res.status,
      ok: res.ok,
      jsonOk,
      bodyBytes: text.length,
      latencyMs: Date.now() - started,
      // Never echo body (may contain account email / plan).
    };
  } catch (e) {
    return {
      label,
      httpStatus: null,
      ok: false,
      error: e instanceof Error ? e.name : "error",
      latencyMs: Date.now() - started,
    };
  }
}

if (!primary) {
  result.diagnosis =
    "EODHD_API_KEY missing in process env / .env.local — MCP 401 may be missing MCP server secret, not app key.";
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

// Same URL shape as app/api/cron/eodhd-usage/route.ts (api_token query, not Bearer).
result.usageEndpoint = await hit(
  `https://eodhd.com/api/user?api_token=${encodeURIComponent(primary)}&fmt=json`,
  "GET /api/user",
);

// Ordinary live endpoint — distinguishes usage-permission vs dead key.
result.liveDataEndpoint = await hit(
  `https://eodhd.com/api/real-time/AAPL.US?api_token=${encodeURIComponent(primary)}&fmt=json`,
  "GET /api/real-time/AAPL.US",
);

if (result.usageEndpoint.ok && result.liveDataEndpoint.ok) {
  result.diagnosis = "usage_and_live_ok — Phase 2.6.1 MCP 401 was likely MCP auth misconfig, not app key.";
} else if (!result.usageEndpoint.ok && result.liveDataEndpoint.ok) {
  result.diagnosis =
    "usage_endpoint_denied_but_live_ok — account usage API may require extra permissions; market data key is valid.";
} else if (result.usageEndpoint.httpStatus === 401 || result.liveDataEndpoint.httpStatus === 401) {
  result.diagnosis =
    "http_401_on_eodhd — key present but rejected (invalid/expired/revoked). Do not rotate here.";
} else {
  result.diagnosis = "unexpected_mixed_failure — inspect httpStatus fields; secrets not printed.";
}

console.log(JSON.stringify(result, null, 2));
