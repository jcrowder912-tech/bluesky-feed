const fs = require('fs');
const path = require('path');

const SAMWELL_HOME = process.env.SAMWELL_HOME || 'C:/Users/Jeff/Samwell-Home';
const { google } = require(path.join(SAMWELL_HOME, 'node_modules', 'googleapis'));

async function run() {
  const [, , query, toEmail] = process.argv;
  if (!query || !toEmail) {
    console.error('Usage: node gmail-forward.js <search-query> <to-email>');
    process.exit(1);
  }

  const credentialsPath = path.join(SAMWELL_HOME, 'credentials', 'client_secret_750835566891-bsflh5s9hfj3uuql6atughjkdlnj8o8u.apps.googleusercontent.com.json');
  const tokensPath = path.join(SAMWELL_HOME, 'credentials', 'gmail.tokens.json');

  const credentials = JSON.parse(fs.readFileSync(credentialsPath, 'utf8'));
  const tokens = JSON.parse(fs.readFileSync(tokensPath, 'utf8'));
  const { client_id, client_secret, redirect_uris } = credentials.installed;

  const auth = new google.auth.OAuth2(client_id, client_secret, redirect_uris[0]);
  auth.setCredentials(tokens);
  const gmail = google.gmail({ version: 'v1', auth });

  // Search for matching message (latest)
  const res = await gmail.users.messages.list({ userId: 'me', maxResults: 1, q: query });
  const messages = res.data.messages;
  if (!messages || messages.length === 0) {
    console.error('No matching email found for query:', query);
    process.exit(1);
  }

  const msgId = messages[0].id;
  console.log(`Found email ID: ${msgId} matching "${query}"`);

  // Get original raw
  const original = await gmail.users.messages.get({ userId: 'me', id: msgId, format: 'raw' });
  const originalRaw = original.data.raw;

  // Craft forward raw (simple prepend)
  const forwardedRaw = `Subject: Fwd: ${original.data.payload.headers.find(h => h.name === 'Subject').value}\nTo: ${toEmail}\n\nForwarded message:\n\n${Buffer.from(originalRaw, 'base64').toString('utf8')}`;
  const rawBytes = Buffer.from(forwardedRaw, 'utf8').toString('base64url');

  // Send forward
  const forward = await gmail.users.messages.send({ userId: 'me', resource: { raw: rawBytes } });
  console.log(`Forwarded to ${toEmail}! New message ID: ${forward.data.id}`);
}

run().catch((err) => {
  console.error('Forward failed:', err.response?.data?.error?.message || err.message);
  process.exit(1);
});