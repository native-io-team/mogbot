#!/usr/bin/env node
/**
 * A caught error is toasted with `toastFailure(showToast, error)` (src/lib/toastFailure.ts),
 * never `showToast(formatCommandError(...), 'error')`: the raw form reports a by-design
 * refusal to telemetry as a bug (issues #71, #78, #86, #97, #98, #99, #105, #110).
 * Fails on a raw one in src/components. A line comment `toast-ok: reason` just above
 * keeps one that must stay (an info toast, a custom wording with its own flag).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) files.push(p);
  }
})('src/components');

const FIRST_ARG = /(?<![.\w])showToast\(\s*((?:`[^`]*`|[^,;`])*?)\s*,\s*['`]?(?:error|info|success)/g;
const offenders = [];
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(FIRST_ARG)) {
    if (!m[1].includes('formatCommandError(')) continue;
    const before = text.slice(0, m.index).split('\n');
    const above = before[before.length - 2] ?? '';
    if (/toast-ok:/.test(above) || /toast-ok:/.test(before[before.length - 1])) continue;
    offenders.push(`${file}:${before.length}`);
  }
}
if (offenders.length) {
  console.log('  Offenders (use toastFailure(showToast, error) from lib/toastFailure):');
  for (const o of offenders.slice(0, 10)) console.log(`    ${o}`);
  process.exit(1);
}
