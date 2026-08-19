'use strict';

const fs = require('fs');
const path = require('path');
const { BskyAgent } = require('@atproto/api');

const CREDS_CANDIDATES = [
  path.join(__dirname, 'bluesky-creds.json'),
  'C:/Users/Jeff/Samwell-Home/credentials/bluesky.json'
];

function resolveCredsPath() {
  const found = CREDS_CANDIDATES.find((p) => fs.existsSync(p));
  return found || CREDS_CANDIDATES[0];
}

function loadCreds() {
  const credsPath = resolveCredsPath();
  if (!fs.existsSync(credsPath)) {
    throw new Error(
      `Missing credentials file: ${credsPath}\n` +
      'Create it with { "identifier": "your-handle.bsky.social", "app_password": "xxxx-xxxx-xxxx-xxxx" }'
    );
  }

  const creds = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
  const missing = ['identifier', 'app_password'].filter((k) => !creds[k]);
  if (missing.length) {
    throw new Error(`Missing credentials: ${missing.join(', ')}`);
  }

  return creds;
}

function extractPostRkey(uri) {
  // at://did:plc:xxx/app.bsky.feed.post/3lxyz
  const parts = String(uri || '').split('/');
  return parts[parts.length - 1] || null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function resolveHandle(agent, fallbackHandle) {
  try {
    const profile = await agent.getProfile({ actor: agent.session.did });
    return profile?.data?.handle || fallbackHandle;
  } catch {
    return fallbackHandle;
  }
}

async function verifyTopPost(agent, actor, expectedUri, options = {}) {
  const attempts = options.attempts || 6;
  const delayMs = options.delayMs || 2000;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const feed = await agent.getAuthorFeed({ actor, limit: 5 });
    const topUri = feed?.data?.feed?.[0]?.post?.uri || null;
    if (topUri === expectedUri) {
      return { verified: true, attempts: attempt };
    }
    if (attempt < attempts) {
      await sleep(delayMs);
    }
  }

  return { verified: false, attempts };
}

async function postToBluesky(text) {
  const creds = loadCreds();
  const agent = new BskyAgent({ service: 'https://bsky.social' });

  console.log('Verifying Bluesky credentials...');
  await agent.login({
    identifier: creds.identifier,
    password: creds.app_password
  });

  const handle = await resolveHandle(agent, creds.identifier);

  const result = await agent.post({
    text,
    createdAt: new Date().toISOString()
  });

  if (!result?.uri) {
    throw new Error('Post failed: Bluesky did not return a post URI.');
  }

  const rkey = extractPostRkey(result?.uri);
  const postUrl = rkey ? `https://bsky.app/profile/${handle}/post/${rkey}` : '(URL unavailable)';

  if (!rkey) {
    throw new Error('Post failed: Bluesky returned a URI without a post key.');
  }

  const verification = await verifyTopPost(agent, agent.session.did, result.uri);
  if (!verification.verified) {
    throw new Error(`Post created but top-of-feed verification failed for URI ${result.uri}`);
  }

  console.log(`LIVE on @${handle} (verified top post in ${verification.attempts} check${verification.attempts === 1 ? '' : 's'}):`);
  console.log(`"${text}"`);
  console.log(`URI: ${result.uri}`);
  console.log(`URL: ${postUrl}`);
}

async function main() {
  const text = process.argv.slice(2).join(' ').trim();
  if (!text) {
    console.error('Usage: node bluesky-post.js "your post text"');
    process.exit(1);
  }

  try {
    await postToBluesky(text);
  } catch (err) {
    const message = err?.message || err?.error || String(err);
    if (/password|auth|invalid/i.test(message)) {
      console.error('Auth failed. Use a Bluesky App Password, not your account password.');
    }
    console.error('Post failed:', message);
    process.exit(1);
  }
}

main();
