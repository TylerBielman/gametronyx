# Hosting a prototype on proto.gametronyx.com

For the Claude session (or person) building a prototype game in **its own repo**. Gametronyx hosts it privately:
Tyler sends a partner `https://proto.gametronyx.com/<slug>/` and the password, they type their name and the password,
and they play. A match relay lets two browsers play each other. How it works on the server: [DESIGN.md §18](DESIGN.md).

You don't change the gametronyx repo for any of this. You need four things in the game's repo: a static web build,
the `gtx-proto.js` client for multiplayer, a GitHub Actions workflow that uploads the build, and a slug.

## 1. The build

- **A static web build**: a folder with `index.html` at its root, plus any JS, CSS, images, audio, `.wasm`. Any engine
  or framework works if it exports to plain files (Vite, Phaser, PixiJS, plain canvas, Godot web, Unity WebGL).
- **It's served under `/<slug>/`**, not at the root. Use **relative asset paths** (Vite: `base: './'`), or absolute
  ones that start with `/<slug>/`. A path like `/assets/x.png` will 404.
- **No server code.** The only back end is the relay (below). Keep game state in the browser.
- **Phones first.** Partners often open it on a phone: make it work at 360–390 px wide and with touch.
- Pre-compressed Unity files (`.br`, `.gz`) are served with the right `Content-Encoding`.
- Optional **`gtx-proto.json`** at the build's root:

  ```json
  { "title": "Zones", "isolated": false }
  ```

  `title` is shown on the prototype list (it defaults to the slug). `isolated: true` sends the cross-origin isolation
  headers (`COOP: same-origin`, `COEP: require-corp`) that threaded builds need for `SharedArrayBuffer` (Godot 4 with
  threads, Unity with threads). Leave it off otherwise, because it blocks loading anything from other sites.

**The slug** is the prototype's address, 2–40 characters of lower-case letters, digits and dashes (`zones`,
`card-duel`). The first repo that uploads a slug owns it. Another repo gets `409` until Tyler deletes it in Admin →
Prototypes.

Limits: 200 MB upload, 500 MB and 5,000 files unpacked, 30 uploads an hour. The last 3 builds are kept and the newest
is live.

## 2. Multiplayer: the match relay

The relay seats players in a **room** and passes each one's messages to the others. It keeps **no game state**, so
choose one of these models:

- **Host-authoritative (recommended):** seat 0 is the host. The host runs the rules, the guest sends its intents
  (`{kind:'play', card:12, zone:'close'}`), and the host checks them, applies them, and sends the new state (or the
  changes) back. Simple, and cheating is moot between two people.
- **Lockstep:** both run the same deterministic rules from the room's `seed` (both get the same number) and exchange
  only inputs.

Hidden information, such as a hand or a face-down card, is visible to anyone who opens the dev tools, because both
browsers run the game. That's fine for a prototype played with a partner.

### The client

Copy [`server/proto-client/gtx-proto.js`](../server/proto-client/gtx-proto.js) into the game (raw link:
`https://raw.githubusercontent.com/TylerBielman/gametronyx/main/server/proto-client/gtx-proto.js`). It's a plain ES
module with no dependencies:

```js
import { connect, whoAmI } from './gtx-proto.js';

const match = connect({ room: 'main', players: 2 });
match.on('status', (s) => {/* 'connecting' | 'open' | 'reconnecting' | 'full' | 'closed' */});
match.on('welcome', ({ you, players, seed }) => {/* you.seat: 0 = host, 1 = guest; players: [{seat, name, connected}] */});
match.on('joined', ({ player, players }) => {/* the other player arrived: the host starts the game */});
match.on('left', ({ player }) => {/* dropped; their seat is held for 2 minutes */});
match.on('back', ({ player }) => {/* back in the same seat: the host re-sends the full state */});
match.on('gone', ({ player }) => {/* gave up the seat */});
match.on('message', ({ from, data }) => {/* data is whatever the other seat sent */});
match.send({ kind: 'state', state });   // to everyone else; match.send(data, seat) for one seat
match.leave();                          // give up the seat now (a "Leave match" button)
const myName = await whoAmI();          // the name typed on the password page (null on the dev server)
```

It reconnects by itself after a drop (a phone locking, a network blip, a Gametronyx deploy) and takes the same seat
back. **Design for that:** whenever someone is `back`, the host sends the whole current state.

**Rooms:** everyone who opens the prototype without a room lands in `main`, so Tyler and his partner just both open
the link. To run more than one match at once, put the room in the address (`/<slug>/?room=abc`) and pass it to
`connect`. A room holds `players` seats (2 by default, up to 8). The first player to open a room sets its size.
Anyone past that gets `full`.

### The protocol (if you don't use the client)

`wss://proto.gametronyx.com/ws/<slug>?room=main&players=2[&rejoin=<token>]`. The page must be on proto.gametronyx.com
and signed in, because the session cookie is the ticket. All frames are JSON text.

| From | Message |
|---|---|
| server | `{type:'welcome', room, size, seed, you:{seat,name,connected}, rejoin, players}` |
| server | `{type:'joined'\|'back'\|'left'\|'gone', player, players}` (`left` adds `rejoin_ms`) |
| server | `{type:'message', from:<seat>, data}` |
| server | `{type:'full'}` then close 4001; `{type:'error', detail}`; `{type:'pong'}` |
| client | `{type:'send', data, to?:<seat>}`, `{type:'leave'}`, `{type:'ping'}` |

Up to 64 KB a message and about 60 a second. A second tab that rejoins the same seat closes the first with code 4000.

## 3. Testing locally

The gametronyx repo has a local stand-in for proto.gametronyx.com that serves your build folder and runs the same
relay, with no password. It needs Node 22.13 or later:

```sh
git clone https://github.com/TylerBielman/gametronyx ../gametronyx   # once
cd ../gametronyx/server && npm ci && npm run build
npm run proto-dev -- --dir ../../<your-game>/dist --slug <slug> --port 8090
```

Open `http://localhost:8090/<slug>/` in **two tabs** (or two browsers) to play yourself. `connect({ name: 'Sam' })`
names a player there; on the real site the name comes from the password page. Add `--host 0.0.0.0` to open it from
a phone on the same Wi-Fi. Pick a free port: other projects run dev servers on this PC.

Before handing off, run a full match in two tabs at phone width (360–390 px), including one player reloading mid-game
and coming back.

## 4. Publishing

The repo must be **owned by Tyler's GitHub account (TylerBielman)**. It can be private. The upload proves which repo
it came from with a GitHub OIDC token, so there's **no secret to create or paste**. Add
`.github/workflows/publish-prototype.yml`:

```yaml
name: Publish prototype

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  id-token: write   # lets the job ask GitHub for a token proto.gametronyx.com can check

concurrency:
  group: publish-prototype
  cancel-in-progress: true

jobs:
  publish:
    runs-on: ubuntu-latest
    env:
      SLUG: zones          # the prototype's address: proto.gametronyx.com/zones/
      BUILD_DIR: dist      # the folder with index.html
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci && npm run build
      - name: Upload to proto.gametronyx.com
        run: |
          test -f "$BUILD_DIR/index.html" || { echo "::error::No $BUILD_DIR/index.html"; exit 1; }
          tar -czf build.tgz -C "$BUILD_DIR" .
          TOKEN=$(curl -fsS -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
            "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=https://proto.gametronyx.com" | jq -r .value)
          curl -sS --fail-with-body -X POST \
            -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/gzip" \
            --data-binary @build.tgz "https://proto.gametronyx.com/api/upload/$SLUG"
```

A good upload answers `201` with `{"slug","version","title","files","bytes","url"}`, and the build is live at once.
Errors come back as `{"detail": "…"}` in the job log, for example a missing `index.html`, a slug another repo owns,
or a repo Tyler doesn't own.

## 5. What Tyler does

1. Admin → **Prototypes** on gametronyx.com: set the password (once).
2. Send the partner the link (`https://proto.gametronyx.com/<slug>/`) and the password.
3. Both open the link and play. Admin → Prototypes shows each build and who is in a match right now. **Hide** takes
   a prototype offline, **Delete** removes it and frees the slug.
