const fs = require('fs');
const path = require('path');

const SAMWELL_HOME = process.env.SAMWELL_HOME || 'C:/Users/Jeff/Samwell-Home';
const { google } = require(path.join(SAMWELL_HOME, 'node_modules', 'googleapis'));

function parseArgs(argv) {
  const args = argv.slice(2);
  const confirm = args.includes('--confirm');
  const outIndex = args.indexOf('--out');
  const outFile = outIndex >= 0 ? args[outIndex + 1] : '';
  const queryParts = args.filter((a, i) => a !== '--confirm' && a !== '--out' && i !== outIndex + 1);
  const query = queryParts.join(' ').trim();
  return { confirm, outFile, query };
}

async function createClient() {
  const credentialsPath = path.join(SAMWELL_HOME, 'credentials', 'client_secret_750835566891-bsflh5s9hfj3uuql6atughjkdlnj8o8u.apps.googleusercontent.com.json');
  const tokensPath = path.join(SAMWELL_HOME, 'credentials', 'gmail.tokens.json');

  const credentials = JSON.parse(fs.readFileSync(credentialsPath, 'utf8'));
  const tokens = JSON.parse(fs.readFileSync(tokensPath, 'utf8'));
  const { client_id, client_secret, redirect_uris } = credentials.installed;

  const auth = new google.auth.OAuth2(client_id, client_secret, redirect_uris[0]);
  auth.setCredentials(tokens);

  return google.gmail({ version: 'v1', auth });
}

async function getEstimate(gmail, query) {
  const res = await gmail.users.messages.list({ userId: 'me', q: query, maxResults: 1 });
  return res.data.resultSizeEstimate || 0;
}

async function moveAllToTrash(gmail, query) {
  let moved = 0;
  let pageToken;
  do {
    const page = await gmail.users.messages.list({
      userId: 'me',
      q: query,
      maxResults: 500,
      pageToken
    });
    const messages = page.data.messages || [];

    for (const msg of messages) {
      await gmail.users.messages.trash({ userId: 'me', id: msg.id });
      moved += 1;
    }

    pageToken = page.data.nextPageToken;
  } while (pageToken);

  return moved;
}

async function run() {
  const { confirm, outFile, query } = parseArgs(process.argv);

  if (!query) {
    console.error('Usage: node gmail-safe-trash.js "QUERY" [--confirm] [--out proof.json]');
    process.exit(1);
  }

  const gmail = await createClient();
  const startedAt = new Date().toISOString();
  const before = await getEstimate(gmail, query);

  let moved = 0;
  let mode = 'preview';

  if (confirm) {
    mode = 'execute';
    moved = await moveAllToTrash(gmail, query);
  }

  const after = await getEstimate(gmail, query);
  const finishedAt = new Date().toISOString();

  const proof = {
    ok: true,
    mode,
    query,
    before,
    moved,
    after,
    startedAt,
    finishedAt,
    verified: after <= Math.max(0, before - moved)
  };

  if (outFile) {
    fs.writeFileSync(outFile, JSON.stringify(proof, null, 2) + '\n', 'utf8');
  }

  console.log(JSON.stringify(proof, null, 2));
}

run().catch((err) => {
  console.error(JSON.stringify({
    ok: false,
    error: err.response?.data?.error?.message || err.message
  }, null, 2));
  process.exit(1);
});
