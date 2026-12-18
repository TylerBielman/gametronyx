// The match relay for prototypes (DESIGN §18.4). Players in a room get seats 0, 1, …; whatever one sends is passed to
// the others. The server keeps no game state: games run host-authoritative on seat 0, or in lockstep from the room's
// seed. Rooms live in memory, so a deploy ends matches; a dropped player has REJOIN_MS to take their seat back.
import { randomBytes, randomInt } from 'node:crypto';

export const REJOIN_MS = 2 * 60_000;
export const MAX_MESSAGE = 64 * 1024;
/** Messages a player may send per second, averaged over a few seconds. */
export const RATE = 60;
export const ROOM = /^[A-Za-z0-9_-]{1,32}$/;

/** The part of a WebSocket the relay uses. */
export interface Socket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

interface Seat {
  seat: number;
  name: string;
  rejoin: string;
  socket: Socket | null;
  goneTimer: ReturnType<typeof setTimeout> | null;
  tokens: number;
  last: number;
}

interface Room {
  key: string;
  name: string;
  size: number;
  seed: number;
  seats: (Seat | null)[];
}

const publicSeat = (s: Seat) => ({ seat: s.seat, name: s.name, connected: s.socket !== null });

export function relay({ rejoinMs = REJOIN_MS, clock = Date.now }: { rejoinMs?: number; clock?: () => number } = {}) {
  const rooms = new Map<string, Room>();

  const send = (socket: Socket | null, message: object) => {
    try {
      socket?.send(JSON.stringify(message));
    } catch {
      /* a closing socket */
    }
  };
  const others = (room: Room, except: Seat, message: object) => {
    for (const s of room.seats) if (s && s !== except) send(s.socket, message);
  };
  const players = (room: Room) => room.seats.filter((s): s is Seat => s !== null).map(publicSeat);

  function release(room: Room, seat: Seat) {
    room.seats[seat.seat] = null;
    others(room, seat, { type: 'gone', player: publicSeat(seat), players: players(room) });
    if (room.seats.every((s) => s === null)) rooms.delete(room.key);
  }

  return {
    /** Seats a player in `room` of prototype `proto`. Returns a handler for their messages and for the socket closing. */
    join(proto: string, roomName: string, opts: { name: string; size: number; rejoin?: string | null }, socket: Socket) {
      const key = `${proto}/${roomName}`;
      let room = rooms.get(key);
      if (!room) {
        const size = Math.min(8, Math.max(2, Math.floor(opts.size) || 2));
        room = { key, name: roomName, size, seed: randomInt(1, 2 ** 31 - 1), seats: Array(size).fill(null) };
        rooms.set(key, room);
      }
      const r = room;

      // Back after a drop: the same seat, with a new socket (an older socket for that seat is closed).
      let seat = opts.rejoin ? r.seats.find((s) => s?.rejoin === opts.rejoin) ?? null : null;
      const rejoined = seat !== null;
      if (seat) {
        if (seat.goneTimer) clearTimeout(seat.goneTimer);
        seat.goneTimer = null;
        const old = seat.socket;
        seat.socket = socket;
        if (old) old.close(4000, 'Opened in another tab');
      } else {
        const free = r.seats.findIndex((s) => s === null);
        if (free < 0) {
          send(socket, { type: 'full', room: r.name, size: r.size });
          socket.close(4001, 'Room full');
          return null;
        }
        seat = { seat: free, name: opts.name, rejoin: randomBytes(18).toString('base64url'), socket, goneTimer: null, tokens: RATE * 3, last: clock() };
        r.seats[free] = seat;
      }
      const me = seat;
      send(socket, { type: 'welcome', room: r.name, size: r.size, seed: r.seed, you: publicSeat(me), rejoin: me.rejoin, players: players(r) });
      others(r, me, { type: rejoined ? 'back' : 'joined', player: publicSeat(me), players: players(r) });

      return {
        message(raw: string) {
          if (me.socket !== socket) return;
          // Token bucket: RATE a second, bursts up to three seconds' worth.
          const t = clock();
          me.tokens = Math.min(RATE * 3, me.tokens + ((t - me.last) / 1000) * RATE);
          me.last = t;
          if (me.tokens < 1) {
            send(socket, { type: 'error', detail: 'Too many messages; slow down.' });
            return;
          }
          me.tokens -= 1;
          if (raw.length > MAX_MESSAGE) {
            send(socket, { type: 'error', detail: `Messages are limited to ${MAX_MESSAGE / 1024} KB.` });
            return;
          }
          let msg: { type?: unknown; data?: unknown; to?: unknown };
          try {
            msg = JSON.parse(raw) as typeof msg;
          } catch {
            send(socket, { type: 'error', detail: 'Send JSON: {"type":"send","data":…}' });
            return;
          }
          if (msg.type === 'ping') return send(socket, { type: 'pong' });
          if (msg.type === 'leave') {
            // Give up the seat at once instead of holding it for a rejoin.
            me.socket = null;
            release(r, me);
            socket.close(1000, 'Left');
            return;
          }
          if (msg.type !== 'send') return send(socket, { type: 'error', detail: 'Unknown message type.' });
          const out = { type: 'message', from: me.seat, data: msg.data ?? null };
          if (typeof msg.to === 'number') {
            const target = r.seats[msg.to];
            if (target && target !== me) send(target.socket, out);
          } else {
            others(r, me, out);
          }
        },
        close() {
          if (me.socket !== socket) return;
          me.socket = null;
          others(r, me, { type: 'left', player: publicSeat(me), players: players(r), rejoin_ms: rejoinMs });
          me.goneTimer = setTimeout(() => release(r, me), rejoinMs);
          me.goneTimer.unref?.();
        },
      };
    },

    /** For admin: rooms with someone in them. */
    rooms() {
      return [...rooms.values()].map((r) => ({ key: r.key, players: players(r) }));
    },
  };
}

export type Relay = ReturnType<typeof relay>;
