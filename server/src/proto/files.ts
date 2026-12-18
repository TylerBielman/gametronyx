// A prototype's build on disk: unpacking an uploaded .tar.gz, and serving its files.
// Builds live in DATA_DIR/protos/<slug>/<version>/. Only plain files and folders are unpacked (no links), every path is
// checked to stay inside the build folder, and size and file counts are capped.
import { createReadStream } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, posix, resolve, sep } from 'node:path';
import { entries } from 'tar';

export const MAX_FILES = 5_000;
export const MAX_UNPACKED = 500 * 1024 * 1024;

export type Unpacked = { ok: true; files: number; bytes: number; manifest: Manifest } | { ok: false; detail: string };

/** Optional `gtx-proto.json` at the build's root. */
export interface Manifest {
  title?: string;
  /** Sends the cross-origin isolation headers some engines need for threads (SharedArrayBuffer). */
  isolated?: boolean;
}

/** A path inside the archive, made relative and checked; null when it isn't safe. */
export function cleanPath(raw: string): string | null {
  if (raw.includes('\0') || raw.includes('\\')) return null;
  const parts = raw.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p === '..')) return null;
  const path = posix.normalize(parts.join('/'));
  return path && path !== '.' ? path : null;
}

/** Unpacks a .tar.gz into `dir` (made fresh). Needs index.html at the root (a single top folder is stepped into). */
export async function unpack(archive: Uint8Array, dir: string): Promise<Unpacked> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const written: { path: string; data: Uint8Array }[] = [];
  let bytes = 0;
  try {
    for await (const entry of entries(archive)) {
      if (entry.type === 'Directory') continue;
      if (entry.type !== 'File' && entry.type !== 'OldFile' && entry.type !== 'ContiguousFile') continue;
      const path = cleanPath(entry.path);
      if (!path) return { ok: false, detail: `Unsafe path in the archive: ${entry.path}` };
      bytes += entry.size ?? 0;
      if (written.length >= MAX_FILES) return { ok: false, detail: `More than ${MAX_FILES} files.` };
      if (bytes > MAX_UNPACKED) return { ok: false, detail: `More than ${MAX_UNPACKED / 1024 / 1024} MB unpacked.` };
      written.push({ path, data: await entry.bytes() });
    }
  } catch {
    return { ok: false, detail: 'That isn’t a readable .tar.gz.' };
  }

  // Step into a single top folder (tar -czf build.tgz dist), so either way of packing works.
  let paths = written;
  if (!paths.some((f) => f.path === 'index.html')) {
    const tops = new Set(paths.map((f) => f.path.split('/')[0]));
    const [top] = [...tops];
    if (tops.size === 1 && paths.some((f) => f.path === `${top}/index.html`)) {
      paths = paths.map((f) => ({ ...f, path: f.path.slice(top.length + 1) })).filter((f) => f.path);
    } else {
      return { ok: false, detail: 'The build needs an index.html at its root.' };
    }
  }

  const root = resolve(dir);
  let manifest: Manifest = {};
  for (const f of paths) {
    const target = resolve(root, f.path);
    if (!target.startsWith(root + sep)) return { ok: false, detail: `Unsafe path in the archive: ${f.path}` };
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, f.data);
    if (f.path === 'gtx-proto.json') {
      try {
        const parsed = JSON.parse(Buffer.from(f.data).toString('utf8')) as Record<string, unknown>;
        manifest = {
          title: typeof parsed.title === 'string' ? parsed.title.trim().slice(0, 80) : undefined,
          isolated: parsed.isolated === true,
        };
      } catch {
        return { ok: false, detail: 'gtx-proto.json isn’t valid JSON.' };
      }
    }
  }
  return { ok: true, files: paths.length, bytes, manifest };
}

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  wasm: 'application/wasm',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  webm: 'video/webm',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  pck: 'application/octet-stream',
  data: 'application/octet-stream',
  bin: 'application/octet-stream',
};

const typeOf = (name: string) => TYPES[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream';

export interface Found {
  file: string;
  size: number;
  mtime: Date;
  headers: Record<string, string>;
}

/** The file for a request path inside a build folder, or null. Folders serve their index.html. */
export async function findFile(dir: string, urlPath: string): Promise<Found | null> {
  let rel: string;
  try {
    rel = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (rel.includes('\0') || rel.includes('\\')) return null;
  const root = resolve(dir);
  let file = resolve(root, '.' + posix.normalize('/' + rel));
  if (file !== root && !file.startsWith(root + sep)) return null;
  let info = await stat(file).catch(() => null);
  if (info?.isDirectory()) {
    file = join(file, 'index.html');
    info = await stat(file).catch(() => null);
  }
  if (!info?.isFile()) return null;

  // Pre-compressed files (Unity's .br/.gz builds) are sent with their encoding and the inner file's type.
  const headers: Record<string, string> = {};
  const name = file.split(sep).pop()!;
  const enc = name.endsWith('.br') ? 'br' : name.endsWith('.gz') ? 'gzip' : null;
  if (enc) {
    headers['content-encoding'] = enc;
    headers['content-type'] = typeOf(name.slice(0, name.lastIndexOf('.')));
  } else {
    headers['content-type'] = typeOf(name);
  }
  return { file, size: info.size, mtime: info.mtime, headers };
}

export const readStream = (file: string) => createReadStream(file);
