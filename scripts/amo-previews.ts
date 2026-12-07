// Replace the AMO listing previews with the store shots in docs/reviews/chrome-store-shots.
// usage: node scripts/amo-previews.ts [--dry-run]
// --dry-run only GETs the listing (and the API key's profile when keys are set) and prints the plan.
// The live run makes one write per 5 minutes: each shot is a POST (image, position) then a
// caption PATCH, and the old previews are deleted only once every shot is on the listing.
// Safe to rerun: done steps are skipped. After a failure, wait 5 minutes before rerunning.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import config from "./firefox-release.json" with { type: "json" };
import { amoJwt } from "./amo-fetch.ts";

const API = "https://addons.mozilla.org/api/v5/";
const SHOTS_DIR = "docs/reviews/chrome-store-shots";
const LOCALE = "en-US";
// AMO's addon edit API answers 429 for minutes after a few quick writes
const WRITE_GAP_MS = 5 * 60_000;
const RETRY_AFTER_429_MS = 10 * 60_000;
const MAX_BYTES = 1_000_000;

export interface Preview {
  id: number;
  position: number;
  caption: Record<string, string> | null;
}

export interface Shot {
  position: number;
  file: string;
  caption: string;
}

export type Step =
  | { kind: "upload"; shot: Shot }
  | { kind: "caption"; preview: Preview; shot: Shot }
  | { kind: "delete"; preview: Preview };

// captions live once, in the CAPTIONS object of compose.html
export function parseCaptions(html: string): Map<number, string> {
  const block = /const CAPTIONS = \{([\s\S]*?)\};/.exec(html)?.[1];
  if (!block) throw new Error("CAPTIONS not found in compose.html");
  return new Map([...block.matchAll(/^\s*(\d+):\s*"([^"]+)",?\s*$/gm)].map((m) => [Number(m[1]), m[2]]));
}

export function pngSize(bytes: Uint8Array): { width: number; height: number } {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || signature.some((b, i) => bytes[i] !== b)) throw new Error("not a PNG");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

export function loadShots(dir = SHOTS_DIR): Shot[] {
  const captions = parseCaptions(readFileSync(`${dir}/compose.html`, "utf8"));
  const files = readdirSync(dir).filter((name) => /^lbcat-shot-\d+-.+\.png$/.test(name));
  const shots = files.map((name) => {
    const number = Number(/^lbcat-shot-(\d+)-/.exec(name)![1]);
    const caption = captions.get(number);
    if (!caption) throw new Error(`no caption for ${name}`);
    const bytes = readFileSync(`${dir}/${name}`);
    const { width, height } = pngSize(bytes);
    if (width !== 1280 || height !== 800) throw new Error(`${name} is ${width}x${height}, want 1280x800`);
    if (bytes.length >= MAX_BYTES) throw new Error(`${name} is ${bytes.length} bytes, AMO wants under 1 MB`);
    return { position: number - 1, file: `${dir}/${name}`, caption };
  });
  shots.sort((a, b) => a.position - b.position);
  if (shots.length === 0 || shots.some((shot, i) => shot.position !== i)) {
    throw new Error(`shots must be numbered 1..n without gaps in ${dir}`);
  }
  return shots;
}

const captionOf = (preview: Preview) => preview.caption?.[LOCALE] ?? "";

// uploads and missing captions come first; deletes only when every shot is already on the listing
export function planSteps(current: Preview[], shots: Shot[]): Step[] {
  const kept = new Set<number>();
  const steps: Step[] = [];
  for (const shot of shots) {
    const done = current.find((p) => !kept.has(p.id) && captionOf(p) === shot.caption);
    // an earlier run that died between POST and caption PATCH leaves a blank preview at the shot's slot
    const blank = current.find((p) => !kept.has(p.id) && !captionOf(p) && p.position === shot.position);
    if (done) kept.add(done.id);
    else if (blank) {
      kept.add(blank.id);
      steps.push({ kind: "caption", preview: blank, shot });
    } else steps.push({ kind: "upload", shot });
  }
  if (steps.length > 0) return steps;
  return current.filter((p) => !kept.has(p.id)).map((preview) => ({ kind: "delete", preview }));
}

// apply a step to a local copy of the listing; uploads land uncaptioned, with placeholder ids below zero
export function simulate(current: Preview[], step: Step): Preview[] {
  if (step.kind === "delete") return current.filter((p) => p.id !== step.preview.id);
  if (step.kind === "upload")
    return [...current, { id: -1 - step.shot.position, position: step.shot.position, caption: null }];
  const caption = { [LOCALE]: step.shot.caption };
  return current.map((p) => (p.id === step.preview.id ? { ...p, caption } : p));
}

// every write a run makes from this listing, in order
export function fullPlan(current: Preview[], shots: Shot[]): Step[] {
  const plan: Step[] = [];
  for (let step = planSteps(current, shots)[0]; step; step = planSteps(current, shots)[0]) {
    plan.push(step);
    current = simulate(current, step);
  }
  return plan;
}

export function inShotOrder(current: Preview[], shots: Shot[]): boolean {
  const sorted = [...current].sort((a, b) => a.position - b.position || a.id - b.id);
  return sorted.length === shots.length && sorted.every((p, i) => captionOf(p) === shots[i].caption);
}

export function describeStep(step: Step): string {
  if (step.kind === "upload") return `upload ${step.shot.file} at position ${step.shot.position}`;
  if (step.kind === "caption") {
    const id = step.preview.id < 0 ? "just uploaded" : step.preview.id;
    return `caption preview ${id} at position ${step.preview.position}: "${step.shot.caption}"`;
  }
  return `delete preview ${step.preview.id} (position ${step.preview.position}, "${captionOf(step.preview)}")`;
}

interface Keys {
  key: string;
  secret: string;
}

async function amo(path: string, init: RequestInit = {}, keys?: Keys): Promise<Response> {
  const headers = new Headers(init.headers);
  if (keys) headers.set("Authorization", `JWT ${amoJwt(keys.key, keys.secret)}`);
  return fetch(new URL(path, API), { ...init, headers, signal: AbortSignal.timeout(60_000) });
}

async function previews(keys?: Keys): Promise<Preview[]> {
  const response = await amo(`addons/addon/${config.addonId}/`, {}, keys);
  if (!response.ok) throw new Error(`AMO addon GET HTTP ${response.status}`);
  return ((await response.json()) as { previews: Preview[] }).previews;
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

// one write; on 429 wait 10 minutes and retry once, never in a loop
async function write(label: string, send: () => Promise<Response>): Promise<Response> {
  let response = await send();
  if (response.status === 429) {
    console.log(`${label}: 429, retrying once in ${RETRY_AFTER_429_MS / 60_000} min`);
    await wait(RETRY_AFTER_429_MS);
    response = await send();
  }
  if (!response.ok) throw new Error(`${label}: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
  return response;
}

async function apply(step: Step, keys: Keys): Promise<void> {
  const base = `addons/addon/${config.addonId}/previews/`;
  const setCaption = (id: number, caption: string) =>
    write(`caption ${id}`, () =>
      amo(
        `${base}${id}/`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ caption: { [LOCALE]: caption } }),
        },
        keys
      )
    );
  if (step.kind === "delete") {
    await write(`delete ${step.preview.id}`, () => amo(`${base}${step.preview.id}/`, { method: "DELETE" }, keys));
    return;
  }
  if (step.kind === "caption") {
    await setCaption(step.preview.id, step.shot.caption);
    return;
  }
  // AMO takes image and position as form data; the caption is the next step, a JSON PATCH
  const { shot } = step;
  await write(`upload ${shot.file}`, () => {
    const form = new FormData();
    form.set("image", new Blob([readFileSync(shot.file)], { type: "image/png" }), shot.file.split("/").pop());
    form.set("position", String(shot.position));
    return amo(base, { method: "POST", body: form }, keys);
  });
}

async function main(args: string[]): Promise<void> {
  const unknown = args.filter((arg) => arg !== "--dry-run");
  if (unknown.length > 0) throw new Error(`unknown arguments: ${unknown.join(" ")}`);
  const dryRun = args.includes("--dry-run");
  const shots = loadShots();
  const key = process.env.WEB_EXT_API_KEY;
  const secret = process.env.WEB_EXT_API_SECRET;
  const keys = key && secret ? { key, secret } : undefined;

  if (keys) {
    // read_dev_agreement false means AMO refuses every write from this key with 403
    const profile = await amo("accounts/profile/", {}, keys);
    if (!profile.ok) throw new Error(`AMO profile GET HTTP ${profile.status}`);
    const { read_dev_agreement: agreed } = (await profile.json()) as { read_dev_agreement?: boolean };
    console.log(`developer agreement accepted: ${agreed ?? "unknown"}`);
    if (agreed === false && !dryRun) throw new Error("accept the AMO developer agreement first");
  } else if (!dryRun) {
    throw new Error("WEB_EXT_API_KEY and WEB_EXT_API_SECRET are required");
  } else {
    console.log("no API keys set: listing read anonymously, developer agreement not checked");
  }

  let current = await previews(keys);
  console.log(`listing now: ${current.length} previews`);
  for (const p of [...current].sort((a, b) => a.position - b.position)) {
    console.log(`  ${p.id} position ${p.position}: "${captionOf(p)}"`);
  }
  const plan = fullPlan(current, shots);
  console.log(
    plan.length === 0 ? "nothing to do" : `plan (${plan.length} writes, ${WRITE_GAP_MS / 60_000} min apart):`
  );
  plan.forEach((step, i) => console.log(`  ${i + 1}. ${describeStep(step)}`));
  if (plan.length === 0 && !inShotOrder(current, shots)) {
    throw new Error("listing has every shot but not in shot order; fix positions by hand");
  }
  if (dryRun || plan.length === 0) return;

  if (!keys) throw new Error("WEB_EXT_API_KEY and WEB_EXT_API_SECRET are required");
  // re-read the listing before each write so a rerun or a dashboard edit never doubles a shot
  for (let i = 0; ; i++) {
    current = await previews(keys);
    if (planSteps(current, shots).length === 0) break;
    if (i >= plan.length) throw new Error("listing did not converge on the plan; stopping");
    if (i > 0) {
      await wait(WRITE_GAP_MS);
      current = await previews(keys);
    }
    const next = planSteps(current, shots)[0];
    if (!next) break;
    console.log(`${new Date().toISOString()} ${describeStep(next)}`);
    await apply(next, keys);
  }
  if (!inShotOrder(current, shots))
    throw new Error("listing has every shot but not in shot order; fix positions by hand");
  console.log(`done: ${current.length} previews, in shot order`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
