const fs = require('fs');
const path = require('path');

const SAMWELL_HOME = process.env.SAMWELL_HOME || 'C:/Users/Jeff/Samwell-Home';
const { google } = require(path.join(SAMWELL_HOME, 'node_modules', 'googleapis'));

async function run() {
  const query = process.argv.slice(2).join(' ').trim();
  if (!query) {
    console.error('Usage: node gmail-search.js "from:linkedin newer_than:7d"');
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

  const list = await gmail.users.messages.list({ userId: 'me', maxResults: 10, q: query });
  const messages = list.data.messages || [];

  console.log(`Search results (${messages.length}) for: ${query}`);
  for (const msg of messages) {
    const full = await gmail.users.messages.get({
      userId: 'me',
      id: msg.id,
      format: 'metadata',
      metadataHeaders: ['From', 'Subject', 'Date']
    });
    const headers = full.data.payload?.headers || [];
    const from = headers.find((h) => h.name.toLowerCase() === 'from')?.value || 'N/A';
    const subject = headers.find((h) => h.name.toLowerCase() === 'subject')?.value || '[No Subject]';
    const date = headers.find((h) => h.name.toLowerCase() === 'date')?.value || 'N/A';
    console.log(`- ${from} | ${subject} | ${date}`);
  }
}

run().catch((err) => {
  console.error('Gmail search failed:', err.response?.data?.error?.message || err.message);
  process.exit(1);
});
