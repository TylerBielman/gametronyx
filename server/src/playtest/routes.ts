// HTTP routes for playtest seasons, all under /api/playtest (docs/DESIGN.md §17).
// Playtesters use a season session token (from an emailed sign-in link); admins use their Gametronyx account.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Player } from '../accounts.js';
import { SlidingWindow } from '../ratelimit.js';
import { EMAIL_KINDS, PlaytestError, type EmailKind, type PersonRow, type PlaytestService } from './service.js';

export const PLAYTEST_PREFIX = '/api/playtest';

export interface PlaytestRouteOptions {
  service: PlaytestService;
  /** The signed-in Gametronyx admin, or null after sending the error. */
  admin: (request: FastifyRequest, reply: FastifyReply) => Promise<Player | null>;
  now: () => Date;
}

const bearer = (request: FastifyRequest) => {
  const header = request.headers.authorization ?? '';
  return /^Bearer\s+\S+$/i.test(header) ? header.replace(/^Bearer\s+/i, '') : null;
};

const body = (request: FastifyRequest) => (request.body && typeof request.body === 'object' ? (request.body as Record<string, unknown>) : {});

const kindOf = (raw: unknown): EmailKind => {
  if (!EMAIL_KINDS.includes(raw as EmailKind)) throw new PlaytestError(400, 'Unknown email.');
  return raw as EmailKind;
};

const idOf = (raw: string): number => {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1) throw new PlaytestError(404, 'Not found');
  return id;
};

export function playtestRoutes(app: FastifyInstance, { service, admin, now }: PlaytestRouteOptions) {
  const P = PLAYTEST_PREFIX;
  const clock = () => now().getTime();
  const HOUR = 60 * 60 * 1000;
  const linkPerEmail = new SlidingWindow(3, HOUR, clock);
  const linkPerIp = new SlidingWindow(20, HOUR, clock);
  const publicPerIp = new SlidingWindow(120, HOUR, clock);

  function limited(reply: FastifyReply, wait: number) {
    void reply.code(429).header('Retry-After', String(wait)).send({ detail: 'Too many tries. Wait a little and try again.' });
    return reply;
  }

  /** The signed-in playtester, or null after sending a 401. */
  function person(request: FastifyRequest, reply: FastifyReply): PersonRow | null {
    const token = bearer(request);
    const p = token ? service.personForSession(token) : null;
    if (!p) void reply.code(401).send({ detail: 'Your sign-in has ended. Get a fresh link by email.' });
    return p;
  }

  // --- public, from the emails ------------------------------------------------------------------------------

  app.post(`${P}/interest`, async (request, reply) => {
    const wait = publicPerIp.take(`ip:${request.ip}`);
    if (wait) return limited(reply, wait);
    return service.interest(body(request).token);
  });

  app.post(`${P}/unsubscribe`, async (request, reply) => {
    const wait = publicPerIp.take(`ip:${request.ip}`);
    if (wait) return limited(reply, wait);
    return service.unsubscribe(body(request).token);
  });

  // RFC 8058 one-click unsubscribe: mail apps POST "List-Unsubscribe=One-Click" here with the token in the URL.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, raw, done) => done(null, raw));
  app.post<{ Querystring: { t?: string } }>(`${P}/unsubscribe/one-click`, async (request) => {
    try {
      service.unsubscribe(request.query.t);
    } catch {
      // An old link: nothing to undo, and the mail app shows nothing either way.
    }
    return { ok: true };
  });

  app.post<{ Params: { slug: string } }>(`${P}/seasons/:slug/link`, async (request, reply) => {
    const email = String(body(request).email ?? '').trim().toLowerCase();
    const wait = linkPerIp.take(`ip:${request.ip}`) || (email ? linkPerEmail.take(`email:${email}`) : 0);
    if (wait) return limited(reply, wait);
    service.season(request.params.slug);
    service.requestLink(request.params.slug, body(request).email);
    // Same answer either way, so the form can't be used to find out who's on the list.
    return reply.code(202).send({ ok: true });
  });

  app.post(`${P}/redeem`, async (request, reply) => {
    const wait = publicPerIp.take(`ip:${request.ip}`);
    if (wait) return limited(reply, wait);
    const b = body(request);
    return service.redeem(b.token, b.timezone);
  });

  // --- signed-in playtesters ----------------------------------------------------------------------------------

  app.get(`${P}/me`, async (request, reply) => {
    const p = person(request, reply);
    return p ? service.page(p) : reply;
  });

  app.put(`${P}/me`, async (request, reply) => {
    const p = person(request, reply);
    return p ? service.saveMe(p, body(request)) : reply;
  });

  app.post(`${P}/me/nda`, async (request, reply) => {
    const p = person(request, reply);
    return p ? service.agreeNda(p, body(request).version) : reply;
  });

  app.post(`${P}/sign-out`, async (request) => {
    const token = bearer(request);
    if (token) service.signOut(token);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>(`${P}/slots/:id/book`, async (request, reply) => {
    const p = person(request, reply);
    if (!p) return reply;
    const result = service.book(p, idOf(request.params.id));
    return { ...result, page: service.page(p) };
  });

  app.delete<{ Params: { id: string } }>(`${P}/slots/:id/book`, async (request, reply) => {
    const p = person(request, reply);
    return p ? service.cancel(p, idOf(request.params.id)) : reply;
  });

  // --- admin --------------------------------------------------------------------------------------------------

  type Slug = { Params: { slug: string } };
  const A = `${P}/admin/seasons/:slug`;

  app.get<Slug>(A, async (request, reply) => ((await admin(request, reply)) ? service.adminSeason(request.params.slug) : reply));

  app.patch<Slug>(A, async (request, reply) => {
    if (!(await admin(request, reply))) return reply;
    service.updateSeason(request.params.slug, body(request));
    return service.adminSeason(request.params.slug);
  });

  app.get<Slug>(`${A}/people`, async (request, reply) => ((await admin(request, reply)) ? service.people(request.params.slug) : reply));

  app.post<Slug>(`${A}/people`, { bodyLimit: 256 * 1024 }, async (request, reply) => {
    if (!(await admin(request, reply))) return reply;
    const b = body(request);
    return service.addPeople(request.params.slug, b.text, b.interested === true);
  });

  app.delete<{ Params: { slug: string; id: string } }>(`${A}/people/:id`, async (request, reply) => {
    if (!(await admin(request, reply))) return reply;
    service.removePerson(request.params.slug, idOf(request.params.id));
    return { ok: true };
  });

  // Just this one person (A94), e.g. a trial run of the sign-up with one tester before the whole list.
  app.post<{ Params: { slug: string; id: string } }>(`${A}/people/:id/send`, async (request, reply) =>
    (await admin(request, reply)) ? service.sendOne(request.params.slug, idOf(request.params.id), kindOf(body(request).kind)) : reply,
  );

  // Chosen people to chosen sessions (U43).
  app.post<Slug>(`${A}/session-invites`, async (request, reply) => {
    if (!(await admin(request, reply))) return reply;
    const b = body(request);
    return service.inviteToSessions(request.params.slug, b.slot_ids, b.person_ids, b.again === true);
  });

  app.get<{ Params: { slug: string; kind: string }; Querystring: { slots?: string } }>(`${A}/preview/:kind`, async (request, reply) => {
    if (!(await admin(request, reply))) return reply;
    const { slug, kind } = request.params;
    if (kind === 'sessions') return service.previewSessions(slug, String(request.query.slots ?? '').split(',').filter(Boolean).map(Number));
    return kind === 'builds' ? service.previewBuilds(slug) : service.preview(slug, kindOf(kind));
  });

  // The page fills in the admin's own address (the leaderboard never keeps account emails).
  app.post<{ Params: { slug: string; kind: string } }>(`${A}/test/:kind`, async (request, reply) => {
    if (!(await admin(request, reply))) return reply;
    const to = String(body(request).to ?? '').trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to) || to.length > 254) return reply.code(400).send({ detail: 'Enter the address to send the test to.' });
    const { slug, kind } = request.params;
    if (kind === 'sessions') return service.sendSessionsTest(slug, body(request).slot_ids ?? [], to);
    return kind === 'builds' ? service.sendBuildsTest(slug, to) : service.sendTest(slug, kindOf(kind), to);
  });

  // iPhone players for TestFlight (U37): the list, and "send the new ones to the engineer now".
  app.get<Slug>(`${A}/testflight`, async (request, reply) => ((await admin(request, reply)) ? service.testflight(request.params.slug) : reply));

  app.post<Slug>(`${A}/testflight/send`, async (request, reply) =>
    (await admin(request, reply)) ? service.sendTestflightNow(request.params.slug) : reply,
  );

  app.post<Slug>(`${A}/send`, async (request, reply) => {
    if (!(await admin(request, reply))) return reply;
    const b = body(request);
    const sent = service.send(request.params.slug, kindOf(b.kind), b.expected);
    return { queued: sent, season: service.adminSeason(request.params.slug) };
  });

  app.get<Slug>(`${A}/slots`, async (request, reply) => ((await admin(request, reply)) ? service.slots(request.params.slug) : reply));

  app.post<Slug>(`${A}/slots`, async (request, reply) =>
    (await admin(request, reply)) ? service.saveSlot(request.params.slug, null, body(request)) : reply,
  );

  app.patch<{ Params: { slug: string; id: string } }>(`${A}/slots/:id`, async (request, reply) =>
    (await admin(request, reply)) ? service.saveSlot(request.params.slug, idOf(request.params.id), body(request)) : reply,
  );

  app.delete<{ Params: { slug: string; id: string } }>(`${A}/slots/:id`, async (request, reply) => {
    if (!(await admin(request, reply))) return reply;
    service.cancelSlot(request.params.slug, idOf(request.params.id));
    return { ok: true };
  });

  app.get<{ Params: { slug: string; id: string } }>(`${A}/slots/:id/roster`, async (request, reply) =>
    (await admin(request, reply)) ? service.roster(request.params.slug, idOf(request.params.id)) : reply,
  );
}
