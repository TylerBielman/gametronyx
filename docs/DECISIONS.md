# Gametronyx decision ledger

Tyler's answers and agent calls are kept apart. Agent calls are defaults Tyler can overrule at any time. When one changes, update [DESIGN.md](DESIGN.md) in the same commit.

## Tyler-approved (2026-09-26 Q&A)

| # | Topic | Decision |
|---|---|---|
| U1 | Project home | New GitHub repo `TylerBielman/gametronyx` |
| U2 | Hosting | Front end on GitHub Pages "for now"; the domain `gametronyx.com` is already owned |
| U3 | DNS | GoDaddy (since moved to Cloudflare, A92) |
| U4 | Budget | **Free only.** Email uses a **new, separate free Resend account** so underdog-football's Resend service is never put at risk |
| U5 | Shared accounts | NEWU's accounts turned out to be a custom FastAPI + Postgres API on the Hetzner server. **Extend that API** into one shared player-accounts service for NEWU and Gametronyx. This supersedes NEWU's earlier "own per-game namespace, no shared SSO" decision |
| U6 | One-off temp passwords | **Single-use, never expire** (revocable). The master code always works until rotated |
| U7 | Game gate | **Launcher-only for now**: links sit behind login and game URLs stay public. May be tightened later |
| U8 | Logged-out visitors | **Showcase + invite requests**: public game cards and link-outs, a login, an invite-code entry, and a "Request an invite" form that feeds an admin queue |
| U9 | Feedback destination | The **game's own repo, username only** (never email), labeled |
| U10 | NEWU link | **Hand off login and drop the basic-auth prompt**: players arrive at NEWU logged in, and NEWU's shared browser password is removed |
| U11 | Feedback popup content | **Free text only**, with a Skip button |
| U12 | Slot capacity | **Seat cap per slot + waitlist** with automatic promotion |
| U13 | Look | ~~Match NEWU~~ (superseded by U21 on 2026-09-26) |
| U14 | Age | **No age check** (invite-only; Tyler vouches for invitees) |
| U15 | Link-outs | **noeasywayup.com only** for now (card link removed by U23). Red Ring is shown only as a scheduled-playtest game, not as a link-out |
| U16 | Scheduling | Use a free existing tool only if it is seamless for players. Research found none that meets the brief, so it is **built in** on the shared API (Cal.com Free was the runner-up; see DESIGN §7) |
| U17 | Discord | Email carries the Discord details; **each slot is also posted as a Discord Scheduled Event** through a bot |
| U18 | Repo visibility | Private while building; **public at launch** so GitHub Pages works on the free plan |
| U19 | NEWU integration (2026-09-26) | **On hold.** No NEWU front-end deploy (it would ship unreleased NEWU work on `main`) and no basic-auth removal (live telemetry depends on it). Gametronyx launches without them; see LAUNCH_CHECKLIST Part G |
| U20 | Discord (2026-09-26) | Skipped at launch; add the bot token and the server settings later |
| U21 | Look (2026-09-26) | **The 80s handheld** from the four mockups: an ironic old Eastern-bloc game company, with the catchphrase "We kill your high score in the face!" No real language: decorative text is **faux-Soviet lettering** only. No price stickers over the game art. The A and B keys must make it obvious what to press. Red Ring's card art is Tyler's hand screenshot |
| U22 | Platforms (2026-09-26) | Cartridges say where each game runs: **Jerboa: mobile or desktop**; **No Easy Way Up and Red Ring: desktop only** |
| U23 | Card link-outs (2026-09-26) | **No "Visit site" link on game cards.** Play already opens the game. Replaces U15's card link-out; the footer link to noeasywayup.com stays |

## Tyler-approved (2026-09-27, leaderboards)

| # | Topic | Decision |
|---|---|---|
| U24 | Leaderboards | Games get leaderboards of players by Gametronyx username. The **back end lives in this repo** (`server/`); **each game's front end lives in that game's repo** (Jerboa: 3-minutes-to-midnight). Nothing leaderboard-related goes in EFdungeon |
| U25 | Jerboa end screen | When the Ring catches him, a celebration with the board and Play again replaces the game-over panel; the player's row always shows, about a third of the way down (3-minutes-to-midnight DECISIONS L1–L3) |

## Tyler-approved (2026-09-28, deploys)

| # | Topic | Decision |
|---|---|---|
| U26 | Hands-off deploys | Tyler no longer deploys by hand. **GitHub deploys the leaderboard server** when a change to `server/` merges to main, and **Claude merges its own PRs once CI is green**, saying what shipped. Tyler can still ask to review anything first. His one remaining step was the one-time key setup (A56) |

## Tyler-approved (2026-10-08, game submissions)

| # | Topic | Decision |
|---|---|---|
| U27 | Who adds external games | **Tyler only, in admin.** Friends send him their game's URL; he pastes it in (DESIGN §16) |
| U28 | Card descriptions | **Free.** The site drafts the pitch from the game page's own text; Tyler edits and approves it. No paid AI model |

## Tyler-approved (2026-10-16, Dice Arena)

| # | Topic | Decision |
|---|---|---|
| U29 | Dice Arena cartridge | **GT-05**, open playtest at `https://dicearena.gametronyx.com` (its own address; gametronyx.com's DNS moved to Cloudflare with every record DNS only, so nothing else changed). Art: the Hollowmere castle-ruin arena banner. Mobile or desktop. Handoff **on**: the API only makes an open playtest launchable (Play button, listed on /play) with handoff on; Dice Arena ignores the `#gtx_handoff` fragment until it redeems it (dicearena #7). Its feedback goes to `TylerBielman/dicearena` through Dice Arena's own bug-report path, so the admin feedback fields stay empty |
| U30 | Ash cartridge | **GT-06**, open playtest at `https://ash.gametronyx.com` for the Unity Fellowship judges (Tyler, 2026-11-16: not for the public, polished enough for judges). A Cloudflare Worker serving static files, like Dice Arena; the page carries noindex. **Desktop only** (mouse and keyboard RTS). Art: a greybox battle shot from build v17. Handoff **on** so it gets a Play button; Ash has no accounts and strips the `#gtx_handoff` fragment unread. Showcase visibility **off**, so only signed-in players see it on /play. Feedback goes to `TylerBielman/mythnow` (private) through Ash's own Worker, so the admin feedback fields stay empty |

## Tyler-approved (2026-12-03, Card Clash season)

| # | Topic | Decision |
|---|---|---|
| U31 | Card Clash playtest season | Dec 19 to Jan 2. Gametronyx captures playtesters, lets them pick sessions including a **mandatory 15-minute Discord welcome**, and invites them to Discord. One bulk invite email with a single "I'm in" button, then one sign-in email with a single button. Minimal account fuss: **passwordless sign-in by email link** (DESIGN §17) |
| U32 | Where Card Clash lives | Gametronyx's **own server** (`server/`, scores.gametronyx.com), Card Clash only, not the shared accounts API. Tyler, 2026-12-03: "it should have its own backend" |
| U33 | Card Clash flow, revised | One email with **two links**: an explainer video and Pick my sessions (which signs them straight in). **No Discord welcome.** The video is an unlisted YouTube link set in admin, not hosted on Gametronyx. Replaces U31's welcome and two-email flow (Tyler, 2026-12-03) |
| U34 | Card Clash reminders | An email **10 minutes before** each booked session, with an opt-out on the Card Clash page (Tyler, 2026-12-03) |
| U35 | Card Clash time zones | Booking emails attach a calendar file and give times with the UTC offset; the season page names the zone it shows times in (Tyler, 2026-12-05) |
| U36 | Card Clash NDA | Playtesters agree to a short digital NDA with **one tap**. They may say they're playtesting Card Clash, and nothing more: no screenshots, video, streaming or details. It ends at public release, or two years after they agree. It is with Tyler's numbered company (Tyler, 2026-12-07; DESIGN §17.4) |
| U37 | Card Clash builds | After someone books, a follow-up email tells them how to get the game, for each platform they picked. **No TestFlight public link**: iPhone players give an address for their TestFlight invite, and Tyler's engineer gets a daily email listing new ones to add. Android and PC are links Tyler sets in admin. The email carries full TestFlight install steps (Tyler, 2026-12-15; DESIGN §17.5) |
| U38 | Card Clash booking emails | A tester's first round of picks gets **one email** listing all their sessions with calendar links, sent **5 minutes after their last pick**, with the "how to get the game" steps folded in. Later adds and changes are emailed one at a time (Tyler, 2026-12-16; DESIGN §17.1) |
| U40 | Prototype uploads | **No GitHub Actions**: Tyler's minutes run out. The game's Claude publishes builds from his PC with an **upload key** made in Admin → Prototypes (Tyler, 2026-12-17; DESIGN §18.3) |
| U39 | Private prototypes | Gametronyx hosts private prototypes at **proto.gametronyx.com**: Tyler sends a partner a link, they enter **one master password**, and they play him PvP in the browser. The games are made in other repos and sessions (Tyler, 2026-12-17; DESIGN §18) |
| U41 | Card Clash Android build | The Google Drive folder is shared as **Anyone with the link** (Viewer), so Android testers need no sign-in and the address they signed up with doesn't matter. Only testers who agreed to the NDA and booked see the link. Set it back to **Restricted** when the season ends (Tyler, 2026-12-20, after a tester who signed up with Hotmail couldn't open the folder; DESIGN §17.5) |
| U42 | Card Clash cancellations | When Tyler cancels several sessions at once, each player gets **one email** listing all of theirs, ganged together like the booking summary (Tyler, 2026-12-22; DESIGN §17.1) |
| U43 | Card Clash session invites | In admin, Tyler **ticks sessions and ticks people** from the Card Clash list, and those people get an invite to those sessions. Each session has its own **invite only** switch: on, only invited people see and can book it; off, everyone sees it and the invite is a nudge (Tyler, 2026-12-31; DESIGN §17.6) |

## Agent calls (for Tyler's review)

| # | Call | Why |
|---|---|---|
| A1 | Front end: React + Vite + TypeScript + Tailwind, `BrowserRouter` + `404.html` fallback | Same stack as NEWU's `ef-app`; the URL fragment is kept free for handoff codes |
| A2 | Gametronyx endpoints live in `EFdungeon/backend` as new routers; extract later if a third site needs accounts | Reuses the existing deploy scripts, migrations and tests. One service, one deploy |
| A3 | API at `api.gametronyx.com` (nginx + certbot on the existing server); NEWU keeps `noeasywayup.com/api` | Clean cross-origin API for the Pages site with no NEWU URL changes |
| A4 | Login by username **or** email; new passwords ≥ 8 characters (existing ones grandfathered) | Email is now collected; 6 was below common guidance |
| A5 | Existing NEWU players add their email once, on their first Gametronyx login | The brief says every playtester provides an email; NEWU accounts have none |
| A6 | Master code lives in the DB and is rotated from admin; `INVITE_CODE` env only seeds it | The brief asks for admin temp-password management |
| A7 | Email verification is not blocking; the welcome email has a confirm link | Keeps sign-up friction low for invited testers |
| A8 | One-time **handoff code** (60 s, single use) in the URL fragment, never the JWT | Keeps long-lived tokens out of URLs and history |
| A9 | Rate limits per §5.8; the `is_active` login fix; `token_version` force-logout | NEWU's docs say to harden before widening the audience |
| A10 | Feedback counts **completed runs**; popup only when launched with a Gametronyx session; counter per browser | Matches "every 3 games played"; direct public visitors can't post |
| A11 | Feedback issue title/body/labels per §6.2; failed GitHub posts retried for 24 h | Nothing is lost if GitHub is down |
| A12 | Sender `playtest@gametronyx.com`; reply-to set in admin | No personal address in code or docs |
| A13 | Systemd timer every minute for emails and retries; idempotent `*_sent_at` guards | The server has no scheduler today |
| A14 | Nightly `pg_dump`, 14-day retention | NEWU's runbook lists backups as missing; emails raise the stakes |
| A15 | Admin = Tyler only at launch; promote others from the Players tab | The brief says "my admin functions" |
| A16 | Activity kept 180 days; failed-login bursts logged, not every failure | Useful without flooding the feed |
| A17 | Game art by URL in v1 (no uploads) | GitHub Pages can't take uploads; keeps v1 small |
| A18 | The 4-hour reminder box starts **unchecked** and then remembers the player's last choice | The brief says players "opt into" it |
| A19 | Sign-up closes at the start time; cancel any time before; the oldest waitlisted player is promoted; the leftover waitlist expires quietly at the start | Simple, predictable rules |
| A20 | No 4-hour reminder for signups made inside the 4-hour window; late or promoted players get the Discord email immediately if already inside 15 minutes | Avoids redundant or missed messages |
| A21 | Confirmation email carries a `.ics` file and an "Add to Google Calendar" link | Lightweight calendar integration without a third-party tool |
| A22 | `users.timezone` is captured from the browser; emails and pages show local times; admin enters times in their own zone, stored as UTC | Players and Tyler may be in different zones |
| A23 | Voice channel is picked from a bot-loaded dropdown; one permanent server invite in Settings (not one per session) | Fewer moving parts; the bot already has access |
| A24 | Slot defaults: 60 minutes, 6 seats (admin settings). Seats can't drop below the confirmed count; time or channel edits email everyone signed up and update the Discord event | Settings, not questions |
| A25 | Reset and confirmation links carry their token in the URL fragment (`/reset#token=…`, `/verify-email#token=…`) | Fragments never reach a server log (GitHub Pages included) |
| A26 | `game_launched` is logged when the API issues the handoff code, not when the game redeems it | One place to log it; no game-side code needed |
| A27 | Login tries the username first and falls back to email only when the input contains `@` | Existing NEWU usernames keep working even if one contains `@` |
| A28 | Rate limits key on nginx's `X-Real-IP`; per-IP-only buckets switch off for loopback; the login lockout counts failures only | `X-Forwarded-For` is spoofable; a proxy misconfiguration shouldn't lock every player out |
| A29 | Without `RESEND_API_KEY_GTX`, emails are marked `disabled` instead of queued | Stale reset links shouldn't fire once a key is added |
| A30 | The API keeps NEWU's specific invite errors ("Invalid invite code", "Invite code already used"); the Gametronyx UI shows one generic message | NEWU's client and tests depend on the specific messages |
| A31 | Fixed a pre-existing bug found while testing: over-size saves and bug reports returned 500 instead of 413 | Separate commit on the same branch; test-provable |
| A32 | Fonts bundled with the site (Fontsource) instead of Google Fonts | No third-party requests from playtesters' browsers; one less outside dependency |
| A33 | ~~Primary buttons use NEWU's red~~ | Superseded by U21 and A45 |
| A34 | Pages deploy is gated on the `PAGES_ENABLED` repo variable | The repo stays private until launch (U18); CI shouldn't be red meanwhile |
| A35 | `GET /games` never returns `play_url`; Play goes through the handoff | Keeps the launcher-only gate (U7) meaningful |
| A36 | Logging out goes through a public `/logout` route | Logging out on a protected page otherwise bounced to `/login?next=…` |
| A37 | Link fragments (`#code`, `#token`) are picked up even on fragment-only navigation, then stripped | Pasting a link into a tab already on that page must still work |
| A38 | `.npmrc` sets `legacy-peer-deps` | npm 10 crashes resolving vitest's optional peers; peers are listed explicitly instead |
| A39 | On phones the account link reads "Me" (the full username is in its tooltip and accessible name) | Wordmark plus Play, Schedule and a username overflowed 360 px; usernames can be 50 characters |
| A40 | Sign-up needs an email on the account; the API refuses without one | The 15-minute Discord link is sent by email |
| A41 | Emails carry times already formatted in each player's zone, stored in the outbox payload | A retried send says exactly what the first attempt would have |
| A42 | A signup waitlisted after the 4-hour mark gets no reminder; one promoted inside 15 minutes gets the Discord email at once | Consistent with A21 |
| A43 | The server go-live is one root command on the box (`gametronyx-go-live.sh`), with the code staged by the box's own Actions runner | Tyler has no bash or rsync on his desktop. Claude stages; Tyler pulls the trigger (EFdungeon's RED lane) |
| A44 | Removing NEWU's basic auth needs a telemetry decision first | `POST /api/telemetry` has its own basic auth and relies on browsers holding the playtest credential |
| A45 | GT-01 details: the signed-out keys are A = Request invite, B = Log in and a level ▶ key = I have a code; signed in, A = Play, B = Schedule and ▶ = My account. Faux letters swap A, N, O, R and W only; the key letters use the headline font | Keeps faux words readable; the ▶ key keeps the invite-code path one tap away. Tyler asked for it level and labelled "I have a code", not "Start" |
| A46 | The leaderboard server is its own package in `server/`: Node 22, TypeScript, Fastify, and SQLite through Node's built-in `node:sqlite` | Same language as the rest of this repo; no native modules to compile; one small container. Its own npm package and CI job keep it apart from the Pages build |
| A47 | It runs on the Hetzner box beside the accounts API, on its own hostname **`scores.gametronyx.com`** (nginx + certbot) and port `127.0.0.1:8004` | GitHub Pages can't run a server. Its own hostname means nothing in EFdungeon or the `api.gametronyx.com` config changes |
| A48 | Players are identified by asking the accounts API `GET /api/auth/me` with the game's session token, cached a minute; the server keeps only user id and username | No shared signing key and no access to the accounts database, so the server holds no secrets; disabled accounts and force-logouts are honoured |
| A49 | Its own SQLite database with a daily copy kept 14 days (`VACUUM INTO`), not a table in the accounts Postgres | Playtest scale; separate storage keeps the two services independent. The box's nightly job only covers Postgres |
| A50 | Boards: each player's best score per season; ties share a rank, earlier first. Replies carry the top 10 and 5 places above and 10 below the viewer | Matches the Jerboa end screen (L3: the player's row a third of the way down) |
| A51 | A game's `ranked_settings` must match the run exactly apart from `free_settings` (Jerboa: seed); per-game sanity checks refuse impossible runs; a resent `run_id` isn't counted twice; 30 posts per player per hour | Keeps honest mistakes and nonsense off the board. The score comes from the browser, so a determined cheat is handled by admin **hide** |
| A52 | Seasons are admin-named ("Playtest 6"). Jerboa is seeded at first start: enabled, season "Playtest 6", Playtest 6's defaults. Changing a game's defaults means starting a new season with the new ranked settings | Scores stay comparable within a season; old seasons stay readable |
| A53 | Deploy: pull this public repo on the box and run `server/deploy/scores-go-live.sh` as root; it's also how updates ship | One root command, like the accounts go-live (A43), without a second Actions runner |
| A54 | Until the `/admin` Leaderboards tab exists, seasons and hiding run on the box: `deploy/scores-admin.sh` (the same rules as the admin API, §15.3) | The server shipped first; the tab is the next step. Like `make_admin` for accounts |
| A56 | U26's deploy: `.github/workflows/deploy-scores.yml` tests the server, then SSHes to the box with the `SCORES_DEPLOY` secret: a deploy key whose `authorized_keys` line is `restrict,command="/usr/local/sbin/gametronyx-scores-deploy"`, so it can only run the deploy (fast-forward `/opt/gametronyx-src` to main, `scores-go-live.sh`, apply seasons), with no shell, forwarding or tty. The secret's last line pins the box's host key. `server/deploy/setup-ci-deploy.sh` makes the key once and keeps no private key on the box | Agents still never SSH to the box, and deploys don't depend on anyone's computer. The log is in Actions, so Claude can read and fix failures. The key can do nothing a merge to main couldn't already |
| A57 | Seasons are code: `server/seasons.json` holds each game's current season, ranked settings, free settings and on/off, and every deploy applies it (`cli.ts apply`: unchanged games are left alone, a new season name starts a fresh board). `scores-admin.sh` stays for hiding scores and one-offs | A new season ships with the change that needs it, reviewed like code, with no SSH |
| A55 | Jerboa posts to `VITE_SCORES_API` (default `https://scores.gametronyx.com`), fixed at build time like the accounts address | A URL override could send the session token elsewhere (3-minutes-to-midnight G-06) |
| A58 | Game submissions (M9, DESIGN §16) run in this repo's `server/`, with their own tables beside the scores; approved external games are merged into the site's card list | Deploys itself on merge (U26); no EFdungeon migration or hand deploy; the server already knows who a member is (A48) |
| A59 | Screenshots come from a headless Chromium in the server's container, at desktop and phone width; public https URLs only | No third-party screenshot service and no cost; the URL check stops the server being pointed at private addresses |
| A60 | External cartridges are public like the others, Play sits behind login (U7) and opens the game's own URL in a new tab | Same gate as today's games; there is no handoff to an external site |
| A61 | Milestones are code: `.github/milestones.json`, synced by `.github/workflows/milestones.yml` on merge | Agents can't create milestones through the GitHub tools they have; the file also records the roadmap |
| A62 | Issue #34: a cartridge's **Insert and play** on the showcase starts the game itself (the same handoff as `/play`), instead of opening `/play` to pick it again. Logged out, the game rides through login as `/play?launch=<slug>`, which starts it once and drops the parameter so Back doesn't relaunch. Open playtests with handoff off get no button, as on `/play` | Tyler: "Don't make me look at a different screen and pick again" |
| A63 | Card Clash season (DESIGN §17): playtesters get **no Gametronyx account**; an emailed sign-in link gives them a 90-day season session. Only people on the list can get a link | Tyler: minimize account creation and fuss. The emailed link proves the address, and U32 keeps the accounts API out of it |
| A64 | The welcome is required **before** picking other sessions, not before attending them. Picking another welcome moves it; it can't be dropped while play sessions are booked | Matches the brief; simple for players |
| A65 | Group emails are HTML with one button, an unsubscribe link and one-click `List-Unsubscribe` headers; they go out at most `bulk_daily_limit` (80) a day, transactional mail first | Resend free is 100/day (U4). Bulk mail without unsubscribe hurts delivery |
| A66 | Link lifetimes: "I'm in" 90 days, unsubscribe a year, season sign-in 21 days, a link from the form 24 hours. Tokens are random and stored hashed. Sign-in links are reusable until they expire | Long enough for the season; a second tap still works; no signing secret to manage |
| A67 | The Discord invite shows on the season page once a welcome is booked, and is in every booking email and the 15-minute email | "Pick the sessions and get a Discord invitation" |
| A68 | Unsubscribe needs one tap on its page; the mail app's one-click header unsubscribes directly | Link scanners open links; they shouldn't unsubscribe people |
| A69 | The playtest server reuses the accounts server's Resend key: the go-live copies `RESEND_API_KEY_GTX` into a mode-600 `email.env` on the box | No paste step for Tyler; the key stays out of the repo and the image |
| A70 | The NDA (U36) is the first step after sign-in. The server holds back the intro, the Discord invite and session booking until they agree, in emails too. The video stays open, because it's in the invite email | The intro can say how to get the game. Someone booked before the NDA existed keeps their seat and can cancel it without agreeing |
| A71 | The whole NDA is on the page with **I agree** right under it: no checkbox, typed name or scroll box. Each yes stores the email, name, time and exact wording, and is refused if the wording changed while they read. No IP address is kept | Visible terms, a clear yes and a record of who, what and when are what courts look for; the emailed sign-in link ties the yes to the address |
| A72 | Editing the NDA in admin applies only to people who haven't agreed yet. An empty NDA switches the step off. Agreements are kept when someone is taken off the list | A typo fix shouldn't make everyone agree again; they have still seen the game |
| A73 | The emailed NDA copy counts as group mail, ahead of queued invites | Resend free is 100 a day (A65): copies can't use the room kept for booking emails. On a full day the copy comes the next day, and the season page always shows it |
| A74 | The NDA names 1605168 B.C. Ltd., uses B.C. law, and asks players who aren't adults to get a parent or guardian's OK | The company named in Tyler's other games' privacy policies; there's no age check (U14) |
| A75 | The build email goes **10 minutes after a player's first booking** (confirmed or waitlisted), once, and only while **Admin → Card Clash → Build email** is on (off by default). Switching it on catches up everyone already booked. Someone who hasn't agreed to the NDA waits until they do. It is sent to unsubscribed people too, like booking emails. Since U38 the steps ride in the session summary; it goes separately only to people whose summary went while it was off | Gives people time to tick their platforms; the switch stops a half-filled email (no Android link yet) going out |
| A76 | The build email is group mail, sent ahead of invites alongside NDA copies | Switching it on with many people booked can't use up Resend's 100 a day (A65) |
| A77 | Sections follow the platforms they ticked, or all three if none. A platform with no link says "not ready yet, it'll be on the season page". The same sections show on the season page under **Get the game** once they've agreed and booked | One place to look again; no second email when a link is added later |
| A78 | iPhone: ticking iPhone fills the TestFlight address with their list address, editable. The engineer email goes at most once every 24 hours, only with new people (booked, NDA agreed), as a list plus a CSV with **no header: first name, last name, email** (the format fastlane `pilot import` uses; App Store Connect's docs don't spell one out). A changed address goes on the next list. Admin can download the CSV or send the new ones now | Tyler: "collect everyone who wants an iPhone link and my engineer adds them" |
| A79 | Season pages (`/playtest`, `/signin`, `/unsubscribe`, `/im-in`) don't show **Log in** in the header to signed-out visitors | Playtesters have no Gametronyx account (A63); the link only led to a login they can't use. Found in the Dec 15 dry run |
| A80 | Admin → Card Clash → Add people no longer has "These people already said yes". The playtest email goes to everyone on the list who hasn't had it or a sign-in email, and every season email greets people by first name ("Hi Sam,") | The box skipped the playtest email and waited for a sign-in email admin stopped sending in U33, so those people would never hear anything. Found in the Dec 15 dry run |
| A81 | PC is offered only while the season has a PC link. Without one, players pick iPhone or Android, and the build email, season page and admin preview have no PC section. Anyone who ticked PC before keeps it on record | Tyler (2026-12-16): players should play on phones, with PC builds handed out by hand as a backup. Leaving the link empty is the switch, so no new setting |
| A82 | Ticking iPhone no longer fills in the signup email for TestFlight. The box is **Your Apple ID email (for TestFlight)**, starts empty, and nobody goes on the engineer's list until they save an address. People who already had the signup email filled in keep it | Tyler (2026-12-16): iPhone players must give the email linked to their Apple ID. A pre-filled signup address could reach the engineer before they noticed and changed it |
| A83 | The engineer's TestFlight list goes at set **send times** instead of at most once a day: 6am, 12pm, 4pm and 10pm Vancouver time by default, editable in Admin → Card Clash → iPhone · TestFlight. Each time sends only if someone new is waiting; someone who becomes due between times waits for the next one. After downtime, a missed time sends once when the server is back | Tyler (2026-12-16) chose the four times. The zone is stored per season (America/Vancouver) rather than taken from the browser, so the times don't move with whoever opens admin |
| A84 | The session summary (U38) goes at once if a time they picked starts within 20 minutes. Waitlisted times are listed with their place in line and no calendar file. Each booked time has its own calendar file with the event ID later emails use. A seat that opens during their first round shows in the summary instead of its own email; Tyler's time changes are still emailed straight away (his cancellations too, until U42 ganged them). Cancelling everything before it goes sends nothing, and the next pick starts over. Everyone booked before this counts as already sent. It's booking mail, so it goes ahead of group mail | One file per session works in every mail app (a multi-event file only half-works in Outlook and Gmail), and the shared ID means a later change updates the same calendar entry. Tyler's changes are news players need at once |
| A85 | The master password is set in **Admin → Prototypes** (at least 8 characters, shown as typed), stored as a scrypt hash, and changing it signs everyone out. The password page also asks for a **name**, which is what the other player sees | A tuning value belongs in admin, not the repo (public) or a question. A name is the least a PvP match needs, and there are no accounts to take it from |
| A86 | Sessions last 30 days in an HttpOnly, SameSite=Lax cookie on proto.gametronyx.com only. 10 password tries per address per 15 minutes | A partner opens the link again over weeks without retyping. The rate limit makes guessing the one password slow |
| A87 | Builds are uploaded by **GitHub Actions in the game's repo with an OIDC token**, accepted only from repos owned by TylerBielman (checked by owner id). The first repo to upload a slug owns it | No deploy secret to make, paste or leak (AGENTS: no secrets). The private game never touches this public repo. The other Claude session can ship builds on its own |
| A88 | Only plain files are unpacked, paths are checked, `index.html` must be at the root, and the newest 3 builds are kept | Safe to unpack and easy to roll back by hand, without filling the disk |
| A89 | The relay is dumb: rooms, seats, a seed, and messages passed on. Seats are held 2 minutes after a drop. Rooms live in memory | Any rules engine works on top of it. Phones lock and networks blip. A deploy ending a match is acceptable for prototypes |
| A90 | Prototypes run in the existing server (port 8004), with routes tied to the proto host. The go-live adds the vhost and certificate once DNS resolves, and only warns before that | No new service or port. Card Clash deploys can't be blocked by a missing DNS record |
| A91 | Upload keys are `gtxk_` + 32 random bytes, shown once, stored hashed, named, and revocable in Admin → Prototypes. A key can publish any slug, including one a GitHub repo uploaded. `publish.mjs` reads the key from `~/.gametronyx/proto-key` or `GTX_PROTO_KEY`, packs with the system `tar` from inside the build folder, and sends the commit sha. GitHub OIDC uploads (A87) still work but are no longer the documented way | U40. One key file outside every repo keeps it out of git. Packing from inside the folder avoids GNU tar reading `C:` as a remote host. A key is Tyler's own, so it isn't bound to one slug |
| A92 | DNS for gametronyx.com is managed at Cloudflare (nameservers arturo/lovisa.ns.cloudflare.com, checked 2026-12-18), so checklist DNS steps point there. Records for the Hetzner server (`api`, `scores`, `proto`) stay **DNS only**: the server gets its own Let's Encrypt certificates over HTTP and serves WebSockets directly | Tyler pointed out the move; `api` already resolves straight to the server, so the new records match it |
| A93 | CI runs `nginx -t` on the proto vhosts in an nginx container with stand-in certificates | The first live install failed on a typo (`ssl_dhparams`) that only the box's nginx caught; the go-live rolled back safely, but CI should catch it first |
| A94 | Admin → Card Clash → People has **Send playtest email** beside each person (**Send it again** once they've had it), so one tester can get it without the rest of the list. It's the same email with a fresh sign-in link, it marks them as emailed so the group send skips them, and it goes ahead of group mail. Not for unsubscribed people or a closed season | Tyler (2026-12-20) wanted to trial the onboarding with one tester first; the only send went to everyone due |
| A95 | New **Android steps** for Admin → Card Clash → Build email: open the link (no sign-in), download the .apk (tap Download anyway if Drive can't scan it), open it from Downloads, allow installs from that source, tap Install, and tap More details, then Install anyway if Play Protect warns. New versions install over the old one. The Android link's admin hint says a Drive link must be Anyone with the link. Pasted in admin by Tyler, not set by a migration, so his own edits aren't overwritten. Google's block on apps from unregistered developers only applies in Brazil, Indonesia, Singapore and Thailand until 2027, so the steps don't cover it | Jack's run-through (U41). Drive shares only with Google accounts for personal Drives: visitor access is for work or school accounts and doesn't work on phones |
| A96 | U42's wait matches U38: the email goes 5 minutes after Tyler's **last** cancel anywhere in the season, or at once to anyone whose cancelled time starts within 20 minutes. It also lists what they still have booked, and carries a calendar cancellation for each seat they held. It goes even if the season is closed meanwhile. Time changes are still emailed one at a time | A season-wide wait keeps a long run of cancels to one email each. Someone about to show up can't wait for it. "What's left" is the first thing a player with several bookings would ask |
| A97 | The Apple ID box's "Not saved yet" note is in the site's dark red, bold, instead of amber, and shows whenever the box differs from the saved address, not only before the first save | Tyler's phone test (2026-12-22, #49): an empty box with no note he could see. Amber on the light box is about 2:1 contrast, and someone who emptied or changed a saved address got no note at all |
| A98 | U43's details: an invite only asks, it doesn't book a seat. Its wording is its own, editable, with preview and test. It's group mail (inside the daily limit) but goes ahead of the playtest email, and doesn't count as having had that email. Sending is all or nothing, and inviting someone again to sessions they already have needs a second yes. People booked before a session goes invite only keep their seat. Someone who has never signed in sees times in the season's zone (Vancouver), not UTC. Opening a session or making it private emails nobody | Seats stay first come, first served as elsewhere. A dated invite shouldn't wait behind a big list. The repeat check stops a double tap emailing people twice. Most first-time invitees are nearer Vancouver time than UTC, and the zone is always named |
| A99 | Session invites to someone whose zone we don't know yet say under the times: "Times are in Vancouver time. Tap the button to see them in yours." Preview and test sends show it too. People who have signed in get their own zone and no note | Tyler (2026-12-31) said yes to the line. The zone comes from the browser at first sign-in, so a first invite can't know it |

## Open items
None block the design. Values Tyler supplies at setup (DESIGN §12): the Discord server ID and invite, the bot token, the Resend key, the GitHub token, and the GoDaddy DNS records.

Leaderboards (live 2026-09-27):
- **Whenever a game's default settings change, start a new season** with the new ranked settings: edit `server/seasons.json` in the same change (A57), or its runs are refused as not ranked.
- Not built yet (DESIGN §13): the `/admin` Leaderboards tab, a player opt-out on `/me`, and removing disabled or deleted accounts from boards automatically.
