#!/usr/bin/env node
// publish.mjs: upload a prototype build to proto.gametronyx.com from your own computer (gametronyx docs/PROTOTYPES.md).
// Copy this file into the game's repo. No dependencies: Node 18+ and the `tar` command (built into Windows 10+, macOS,
// Linux and Git Bash). Uses no GitHub Actions minutes.
//
//   node publish.mjs --dir dist --slug zones
//
// The upload key comes from Admin → Prototypes on gametronyx.com. It's read from the GTX_PROTO_KEY environment
// variable, or else from the file ~/.gametronyx/proto-key (C:\Users\<you>\.gametronyx\proto-key on Windows).
// Never commit it.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    dir: { type: 'string', default: 'dist' },
    slug: { type: 'string' },
    url: { type: 'string', default: 'https://proto.gametronyx.com' },
  },
});
const fail = (message) => {
  console.error(`publish: ${message}`);
  process.exit(1);
};

const dir = resolve(values.dir);
if (!values.slug) fail('give the prototype\'s slug: --slug <name>');
if (!existsSync(join(dir, 'index.html'))) fail(`no index.html in ${dir} (build first, or pass --dir)`);

const keyFile = join(homedir(), '.gametronyx', 'proto-key');
const key = (process.env.GTX_PROTO_KEY || (existsSync(keyFile) ? readFileSync(keyFile, 'utf8') : '')).trim();
if (!key.startsWith('gtxk_')) fail(`no upload key: make one in gametronyx.com → Admin → Prototypes and save it in ${keyFile}`);

// Pack from inside the folder, so no drive letters reach tar (GNU tar reads "C:" as a remote host).
const archive = execFileSync('tar', ['-czf', '-', '.'], { cwd: dir, maxBuffer: 300 * 1024 * 1024 });

let sha = '';
try {
  sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
} catch {
  /* not a git checkout */
}

const target = `${values.url.replace(/\/$/, '')}/api/upload/${encodeURIComponent(values.slug)}${sha ? `?sha=${sha}` : ''}`;
console.log(`Uploading ${(archive.length / 1024 / 1024).toFixed(1)} MB to ${target.split('?')[0]} …`);
const res = await fetch(target, {
  method: 'POST',
  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/gzip' },
  body: archive,
});
const body = await res.json().catch(() => ({}));
if (!res.ok) fail(`${res.status}: ${body.detail ?? 'upload failed'}`);
console.log(`Published build ${body.version} of “${body.title}” (${body.files} files): ${body.url}`);
