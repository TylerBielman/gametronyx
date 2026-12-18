// gtx-proto.js: the browser side of Gametronyx's prototype match relay (gametronyx repo, docs/PROTOTYPES.md).
// Copy this file into your game. No dependencies; plain ES module.
//
//   import { connect } from './gtx-proto.js';
//   const match = connect({ room: 'main', players: 2 });
//   match.on('welcome', ({ you, players, seed }) => { … });   // you.seat is 0 or 1; seat 0 is the host
//   match.on('joined', ({ player, players }) => { … });       // someone took a seat
//   match.on('left', ({ player }) => { … });                  // dropped; their seat is held 2 minutes
//   match.on('back', ({ player }) => { … });                  // came back to the same seat
//   match.on('gone', ({ player }) => { … });                  // seat given up
//   match.on('message', ({ from, data }) => { … });           // what another seat sent
//   match.on('status', (s) => { … });                         // 'connecting' | 'open' | 'reconnecting' | 'full' | 'closed'
//   match.send({ kind: 'play', card: 12 });                   // to everyone else; send(data, seat) for one seat
//   match.leave();                                            // give up the seat now
//
// It works out the prototype from the page address (/<slug>/…) and talks to the same host, so the same build runs on
// proto.gametronyx.com and on the local dev server (npm run proto-dev). It reconnects by itself and takes the same
// seat back.

export function connect({ room = 'main', players = 2, name = '', slug = location.pathname.split('/')[1] } = {}) {
  const handlers = {};
  const emit = (type, payload) => (handlers[type] || []).forEach((fn) => fn(payload));
  let socket = null;
  let rejoin = null;
  let closed = false;
  let tries = 0;
  const state = { you: null, players: [], seed: null, status: 'connecting' };

  const setStatus = (s) => {
    state.status = s;
    emit('status', s);
  };

  function open() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const q = new URLSearchParams({ room, players: String(players) });
    if (rejoin) q.set('rejoin', rejoin);
    if (name) q.set('name', name);
    socket = new WebSocket(`${proto}//${location.host}/ws/${encodeURIComponent(slug)}?${q}`);
    socket.onopen = () => {
      tries = 0;
    };
    socket.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.players) state.players = msg.players;
      if (msg.type === 'welcome') {
        rejoin = msg.rejoin;
        state.you = msg.you;
        state.seed = msg.seed;
        setStatus('open');
      }
      if (msg.type === 'full') {
        closed = true;
        setStatus('full');
      }
      emit(msg.type, msg);
    };
    socket.onclose = (event) => {
      if (closed || event.code === 4000) {
        if (!closed) setStatus('closed');
        closed = true;
        return;
      }
      // Dropped (network, a deploy): try again, backing off up to 10 s. The seat is held for 2 minutes.
      setStatus('reconnecting');
      const wait = Math.min(10_000, 500 * 2 ** tries++);
      setTimeout(open, wait);
    };
  }
  open();

  return {
    state,
    on(type, fn) {
      (handlers[type] = handlers[type] || []).push(fn);
      return () => (handlers[type] = handlers[type].filter((f) => f !== fn));
    },
    send(data, to) {
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(to === undefined ? { type: 'send', data } : { type: 'send', data, to }));
        return true;
      }
      return false;
    },
    leave() {
      closed = true;
      if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'leave' }));
      else socket?.close();
      setStatus('closed');
    },
  };
}

/** The signed-in player's name on proto.gametronyx.com (null on the dev server or when signed out). */
export async function whoAmI() {
  try {
    const res = await fetch('/api/me', { credentials: 'same-origin' });
    return res.ok ? (await res.json()).name : null;
  } catch {
    return null;
  }
}
