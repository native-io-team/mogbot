#!/usr/bin/env node
// Release gate: no security fix held apart may be forgotten.
//
// 1.1.3 shipped without the Windows DLL search-order fix: it was held apart
// in 25c118a65 ("it comes back as the next commit") and never came back,
// and nothing noticed. Now every hold is a line in docs/security/holds.json,
// and a release stops while any of them is open.
//
//   1. Every commit on HEAD whose message holds something apart (the words
//      below, or a `Security-Hold:` trailer) must be listed in holds.json by
//      its SHA. An unlisted hold fails: it is exactly the one that gets lost.
//   2. Every listed hold must name the commit that closed it (`closed_by`),
//      and that commit must be on HEAD. An open hold fails, naming it.
//
// Run by scripts/release.sh before tagging and by scripts/release-mac.sh
// before publishing. `node scripts/check-security-holds.mjs` to run it alone.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOLDS = path.join(root, 'docs/security/holds.json');

/** Words a commit uses when it holds a change apart for later. */
export const HOLD_RE =
  /hold[^\n]{0,60}\bapart\b|held apart|comes back as the next commit|stays? out until|^Security-Hold:/im;

const git = (...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

function onHead(sha) {
  try {
    git('merge-base', '--is-ancestor', sha, 'HEAD');
    return true;
  } catch {
    return false;
  }
}

export function check() {
  const holds = JSON.parse(readFileSync(HOLDS, 'utf8')).holds;
  const problems = [];
  const listed = (sha) => holds.some((h) => sha.startsWith(h.held) || h.held.startsWith(sha));

  // Each commit: full SHA, a NUL, its whole message, a record separator.
  const log = git('log', '--format=%H%x00%B%x1e', 'HEAD');
  for (const rec of log.split('\x1e')) {
    const [sha, msg] = rec.trim().split('\x00');
    if (!sha || !msg || !HOLD_RE.test(msg)) continue;
    if (!listed(sha)) {
      problems.push(
        `unrecorded hold ${sha.slice(0, 9)} "${msg.split('\n')[0].slice(0, 90)}": add it to docs/security/holds.json`
      );
    }
  }
  for (const h of holds) {
    if (!h.closed_by) {
      problems.push(`open security hold "${h.id}" (held in ${h.held}): ${h.summary}`);
    } else if (!onHead(h.closed_by)) {
      problems.push(`security hold "${h.id}" says closed by ${h.closed_by}, which isn't on this branch`);
    }
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = check();
  if (problems.length) {
    console.error('Security holds stop this release:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('Security holds: none open.');
}
