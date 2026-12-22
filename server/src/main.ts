// Entry point: node --disable-warning=ExperimentalWarning dist/main.js (see Dockerfile).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { accountsClient } from './accounts.js';
import { buildApp } from './app.js';
import { backupIfDue } from './backup.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { resendTransport, sendDue } from './playtest/email.js';
import { playtestService } from './playtest/service.js';
import { githubVerifier } from './proto/oidc.js';

const config = loadConfig();
mkdirSync(config.dataDir, { recursive: true });
const db = openDb(join(config.dataDir, 'scores.db'));
const playtest = playtestService(db, { site: config.siteUrl, api: config.publicUrl });
const proto = config.proto
  ? {
      host: config.proto.host,
      dataDir: config.dataDir,
      verify: githubVerifier({ audience: `https://${config.proto.host}`, ownerId: config.proto.githubOwnerId }),
    }
  : undefined;
const app = buildApp({ db, accounts: accountsClient(config.accountsApi), corsOrigins: config.corsOrigins, logger: true, playtest, proto });
const transport = config.email.apiKey ? resendTransport(config.email) : null;

const backup = () => {
  try {
    app.log.info({ file: backupIfDue(db, join(config.dataDir, 'backups')) }, 'daily backup present');
  } catch (error) {
    app.log.error(error, 'backup failed');
  }
};
backup();
setInterval(backup, 6 * 60 * 60 * 1000).unref();

// Playtest email: the 10-minute reminders, session summaries, cancellations, build emails, the engineer's TestFlight list, then whatever is queued
// (DESIGN §17).
const mail = async () => {
  try {
    playtest.queueStartingSoon();
    playtest.queueSummaries();
    playtest.queueCancellations();
    playtest.queueBuilds();
    playtest.queueTestflight();
    const sent = await sendDue(db, transport);
    if (sent.sent || sent.failed || sent.retry) app.log.info(sent, 'playtest email');
  } catch (error) {
    app.log.error(error, 'playtest email failed');
  }
};
setInterval(() => void mail(), 30 * 1000).unref();

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    void app.close().then(() => {
      db.close();
      process.exit(0);
    });
  });
}

await app.listen({ host: config.host, port: config.port });
app.log.info({ accountsApi: config.accountsApi, origins: config.corsOrigins, email: transport ? 'resend' : 'disabled' }, 'server ready');
