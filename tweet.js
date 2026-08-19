const fs = require('fs');
const path = require('path');
const { TwitterApi } = require('twitter-api-v2');

const credsPath = path.join(__dirname, 'twitter-creds.json');
const creds = JSON.parse(fs.readFileSync(credsPath, 'utf8'));

function ensureCreds() {
  const required = ['consumer_key', 'consumer_secret', 'access_token', 'access_token_secret'];
  const missing = required.filter((k) => !creds[k]);
  if (missing.length) {
    throw new Error(`Missing credentials: ${missing.join(', ')}`);
  }
}

async function verifyAuth(client) {
  console.log('Verifying X credentials...');
  const me = await client.v2.me();
  const handle = me?.data?.username || creds.username || 'unknown';
  console.log(`Auth verified for @${handle}`);
}

async function postTweet(text) {
  ensureCreds();

  if (!text || !text.trim()) {
    throw new Error('Usage: node tweet.js "your post text"');
  }

  const client = new TwitterApi({
    appKey: creds.consumer_key,
    appSecret: creds.consumer_secret,
    accessToken: creds.access_token,
    accessSecret: creds.access_token_secret,
  });

  await verifyAuth(client);

  const tweet = await client.v2.tweet(text.trim());
  const username = creds.username || 'i/user';
  const url = `https://x.com/${username}/status/${tweet.data.id}`;

  console.log(`Posted to @${username}:`);
  console.log(`"${text.trim()}"`);
  console.log(`URL: ${url}`);
}

async function main() {
  const text = process.argv.slice(2).join(' ');
  try {
    await postTweet(text);
  } catch (err) {
    const message = err?.data?.detail || err?.data?.title || err?.message || String(err);
    if (/unauthorized|authenticate/i.test(message)) {
      console.error('Auth failed before posting. Check token validity and app Read/Write permission.');
    }
    console.error('Post failed:', message);
    process.exit(1);
  }
}

main();
