// Local stand-in for proto.gametronyx.com, for building a prototype: serves one build folder and runs the same match
// relay, with no password. Open it in two browser tabs (or two devices on the same network) to play yourself.
//
//   cd server && npm ci && npm run build
//   npm run proto-dev -- --dir ../../my-game/dist --slug my-game [--port 8090] [--host 0.0.0.0]
//
// Then open http://localhost:8090/my-game/ twice. Add ?name=Sam to the relay URL to name a player (the gtx-proto.js
// client passes its `name` option); on the real site names come from the password page.
import Fastify from 'fastify';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { openDb } from '../db.js';
import { relay } from './relay.js';
import { protoRoutes } from './routes.js';
import { protoStore } from './store.js';

const { values } = parseArgs({
  options: {
    dir: { type: 'string' },
    slug: { type: 'string', default: 'game' },
    port: { type: 'string', default: '8090' },
    host: { type: 'string', default: '127.0.0.1' },
    title: { type: 'string' },
  },
});
if (!values.dir || !existsSync(resolve(values.dir, 'index.html'))) {
  console.error('Usage: npm run proto-dev -- --dir <build folder with index.html> --slug <name> [--port 8090] [--host 0.0.0.0]');
  process.exit(1);
}
const now = () => new Date();
const db = openDb(':memory:');
const app = Fastify({ logger: { level: 'warn' } });
await protoRoutes(app, {
  host: null,
  dataDir: resolve('.proto-dev'),
  store: protoStore(db, now),
  relay: relay(),
  verify: async () => ({ ok: false, detail: 'No uploads on the dev server.' }),
  admin: async (_request, reply) => {
    void reply.code(404).send({ detail: 'No admin on the dev server.' });
    return null;
  },
  now,
  dev: { slug: values.slug!, dir: resolve(values.dir), title: values.title ?? values.slug! },
});
await app.listen({ host: values.host, port: Number(values.port) });
console.log(`Prototype dev server: http://localhost:${values.port}/${values.slug}/  (relay: ws://localhost:${values.port}/ws/${values.slug}?room=main)`);
