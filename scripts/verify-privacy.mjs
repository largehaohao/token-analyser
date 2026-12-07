// Enforces the product's privacy non-goals as code: no remote resources, no
// beacons, no analytics. The prose versions of these rules lived in
// DESIGN.md/UX-CONTRACT.md; this check fails CI when they regress.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = `${dir}/${name}`;
    if (statSync(full).isDirectory()) return walk(full);
    return /\.(css|ts|tsx)$/.test(name) ? [full] : [];
  });
}

const cssFiles = walk(`${root}apps/web/src`).filter((f) => f.endsWith(".css"));
const srcFiles = [
  ...walk(`${root}apps/web/src`),
  ...walk(`${root}packages/engine/src`),
];

let checked = 0;
for (const file of cssFiles) {
  const text = readFileSync(file, "utf8");
  assert.ok(
    !/url\(\s*["']?https?:/i.test(text),
    `${file}: remote url() — fonts and assets must be local`,
  );
  assert.ok(
    !/@import\s+url\(/i.test(text),
    `${file}: remote @import — fonts and assets must be local`,
  );
  checked += 1;
}
for (const file of srcFiles) {
  const text = readFileSync(file, "utf8");
  assert.ok(
    !/sendBeacon|google-analytics|googletagmanager|segment\.io|posthog/i.test(
      text,
    ),
    `${file}: telemetry/beacon reference — nothing leaves the machine`,
  );
  checked += 1;
}
console.log(`Privacy non-goals verified across ${checked} files.`);