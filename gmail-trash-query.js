const fs = require('fs');
const path = require('path');

const SAMWELL_HOME = process.env.SAMWELL_HOME || 'C:/Users/Jeff/Samwell-Home';

function loadGoogleApis() {
  try {
    return require('googleapis');
  } catch (_) {
    return require(path.join(SAMWELL_HOME, 'node_modules', 'googleapis'));
  }
}

const { google } = loadGoogleApis();

function resolveCredentialsPaths() {
  const localCredentialsPath = path.join(__dirname, 'credentials', 'client_secret_750835566891-bsflh5s9hfj3uuql6atughjkdlnj8o8u.apps.googleusercontent.com.json');
  const localTokensPath = path.join(__dirname, 'credentials', 'gmail.tokens.json');
  const fallbackCredentialsPath = path.join(SAMWELL_HOME, 'credentials', 'client_secret_750835566891-bsflh5s9hfj3uuql6atughjkdlnj8o8u.apps.googleusercontent.com.json');
  const fallbackTokensPath = path.join(SAMWELL_HOME, 'credentials', 'gmail.tokens.json');

  return {
    credentialsPath: fs.existsSync(localCredentialsPath) ? localCredentialsPath : fallbackCredentialsPath,
    tokensPath: fs.existsSync(localTokensPath) ? localTokensPath : fallbackTokensPath,
  };
}

async function collectMessageIds(gmail, query) {
  const ids = [];
  let pageToken;

  do {
    const page = await gmail.users.messages.list({
      userId: 'me',
      q: query,
      maxResults: 500,
      pageToken,
    });

    for (const msg of (page.data.messages || [])) {
      ids.push(msg.id);
    }

    pageToken = page.data.nextPageToken;
  } while (pageToken);

  return ids;
}

async function run() {
  const args = process.argv.slice(2);
  const confirm = args.includes('--confirm');
  const query = args.filter((a) => a !== '--confirm').join(' ').trim();

  if (!query) {
    console.error('Usage: node gmail-trash-query.js "from:linkedin is:unread" [--confirm]');
    process.exit(1);
  }

  const { credentialsPath, tokensPath } = resolveCredentialsPaths();

  const credentials = JSON.parse(fs.readFileSync(credentialsPath, 'utf8'));
  const tokens = JSON.parse(fs.readFileSync(tokensPath, 'utf8'));
  const { client_id, client_secret, redirect_uris } = credentials.installed;

  const auth = new google.auth.OAuth2(client_id, client_secret, redirect_uris[0]);
  auth.setCredentials(tokens);
  const gmail = google.gmail({ version: 'v1', auth });

  const beforeIds = await collectMessageIds(gmail, query);
  const beforeCount = beforeIds.length;
  console.log(`Matched ${beforeCount} messages for: ${query}`);

  if (!confirm) {
    console.log('Dry run only. Re-run with --confirm to move matches to Trash.');
    return;
  }

  let moved = 0;
  for (const id of beforeIds) {
    try {
      await gmail.users.messages.trash({ userId: 'me', id });
      moved += 1;
      if (moved % 25 === 0) {
        console.log(`Progress: moved ${moved}/${beforeCount}`);
      }
    } catch (err) {
      const msg = err.response?.data?.error?.message || err.message;
      console.log(`Warning: failed to trash ${id}: ${msg}`);
    }
  }

  const afterIds = await collectMessageIds(gmail, query);
  const afterCount = afterIds.length;

  console.log(`Moved ${moved} messages to Trash.`);
  console.log(`Verification: before=${beforeCount}, after=${afterCount}`);

  if (afterCount > 0) {
    console.log('Warning: some messages still match query after move.');
  }
}

run().catch((err) => {
  console.error('Gmail trash operation failed:', err.response?.data?.error?.message || err.message);
  process.exit(1);
});
