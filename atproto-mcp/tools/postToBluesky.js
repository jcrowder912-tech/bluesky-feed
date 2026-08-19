'use strict';

const fs = require('fs');
const path = require('path');
const { BskyAgent } = require('@atproto/api');

// ============================================================================
// Configuration & Paths
// ============================================================================

const WORKSPACE_ROOT = path.resolve(__dirname, '..');
const CREDS_CANDIDATES = [
  path.join(WORKSPACE_ROOT, 'bluesky-creds.json'),
  path.join(WORKSPACE_ROOT, '..', 'bluesky-creds.json'),
  'C:/Users/Jeff/Samwell-Home/credentials/bluesky.json'
];
const POST_LOG_PATH = path.join(WORKSPACE_ROOT, 'logs', 'bluesky-posts.jsonl');

// ============================================================================
// Credentials & Authentication
// ============================================================================

function resolveCredsPath() {
  const found = CREDS_CANDIDATES.find((p) => fs.existsSync(p));
  return found || CREDS_CANDIDATES[0];
}

function loadCreds() {
  const credsPath = resolveCredsPath();
  if (!fs.existsSync(credsPath)) {
    throw new Error(
      `Missing credentials file: ${credsPath}\n` +
      'Create it with { "identifier": "samwellclaw.bsky.social", "app_password": "xxxx-xxxx-xxxx-xxxx" }'
    );
  }

  const creds = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
  const missing = ['identifier', 'app_password'].filter((k) => !creds[k]);
  if (missing.length) {
    throw new Error(`Missing credentials: ${missing.join(', ')}`);
  }
  return creds;
}

async function loginAgent() {
  const creds = loadCreds();
  const agent = new BskyAgent({ service: 'https://bsky.social' });
  await agent.login({ identifier: creds.identifier, password: creds.app_password });
  return agent;
}

// ============================================================================
// Logging & Utilities
// ============================================================================

function formatPreview(text, max = 180) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

function extractPostRkey(uri) {
  const parts = String(uri || '').split('/');
  return parts[parts.length - 1] || null;
}

function appendPostLog(entry) {
  fs.mkdirSync(path.dirname(POST_LOG_PATH), { recursive: true });
  const row = {
    loggedAt: new Date().toISOString(),
    ...entry
  };
  fs.appendFileSync(POST_LOG_PATH, `${JSON.stringify(row)}\n`, 'utf8');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ============================================================================
// Profile & Verification
// ============================================================================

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

// ============================================================================
// Core Posting Logic
// ============================================================================

async function postText(agent, text) {
  const clean = String(text || '').trim();
  if (!clean) throw new Error('Post text cannot be empty.');

  const res = await agent.post({ text: clean, createdAt: new Date().toISOString() });
  if (!res?.uri) {
    throw new Error('Post failed: Bluesky did not return a post URI.');
  }

  const handle = await resolveHandle(agent, agent?.session?.handle || 'unknown');
  const rkey = extractPostRkey(res?.uri);
  if (!rkey) {
    throw new Error('Post failed: Bluesky returned a URI without a post key.');
  }

  const url = `https://bsky.app/profile/${handle}/post/${rkey}`;

  // Verify the post appears at the top of the feed
  const verification = await verifyTopPost(agent, agent.session.did, res.uri);
  if (!verification.verified) {
    throw new Error(`Post created but top-of-feed verification failed for URI ${res.uri}`);
  }

  return {
    uri: res.uri,
    url,
    handle,
    verifiedAttempts: verification.attempts
  };
}

async function postWithAudit(agent, text, source = 'mcp-tool') {
  const clean = String(text || '').trim();
  const requestId = `post-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const preview = formatPreview(clean);

  appendPostLog({
    event: 'attempt',
    requestId,
    source,
    preview,
    textLength: clean.length
  });

  try {
    const result = await postText(agent, clean);
    appendPostLog({
      event: 'success',
      requestId,
      source,
      preview,
      textLength: clean.length,
      uri: result.uri,
      url: result.url,
      verifiedAttempts: result.verifiedAttempts
    });
    return result;
  } catch (err) {
    appendPostLog({
      event: 'error',
      requestId,
      source,
      preview,
      textLength: clean.length,
      error: err?.message || String(err)
    });
    throw err;
  }
}

// ============================================================================
// Main Tool Export
// ============================================================================

/**
 * Post text to Bluesky with verification and proof.
 * 
 * Uses proof-based posting pattern from samwell.js:
 * - Validates input
 * - Posts to Bluesky 
 * - Verifies post appears in feed
 * - Returns URI and URL proof
 * 
 * @param {object} params - Tool parameters
 * @param {string} params.text - The post text (required)
 * @param {string} [params.altText] - Alt text for image attachments (future use)
 * @returns {object} { verified, handle, uri, url, verifiedAttempts, message }
 * @throws {Error} If validation fails or posting/verification fails
 */
async function postToBluesky(params) {
  const { text, altText } = params || {};
  
  if (!text || typeof text !== 'string') {
    throw new Error('postToBluesky: text parameter is required and must be a string.');
  }

  const cleanText = String(text).trim();
  if (!cleanText) {
    throw new Error('postToBluesky: text cannot be empty or whitespace-only.');
  }

  if (cleanText.length > 300) {
    throw new Error('postToBluesky: text exceeds 300 character limit.');
  }

  // Validate altText if provided
  if (altText !== undefined && altText !== null) {
    if (typeof altText !== 'string') {
      throw new Error('postToBluesky: altText must be a string.');
    }
    if (String(altText).length > 1000) {
      throw new Error('postToBluesky: altText exceeds 1000 character limit.');
    }
  }

  console.log(`[postToBluesky] Posting ${cleanText.length} char(s)${altText ? ' + alt text' : ''}`);

  let agent;
  try {
    agent = await loginAgent();
  } catch (err) {
    throw new Error(`postToBluesky: Authentication failed. ${err?.message || String(err)}`);
  }

  try {
    const result = await postWithAudit(agent, cleanText, 'mcp-postToBluesky');

    // Return proof structure for caller verification
    return {
      verified: true,
      handle: result.handle,
      uri: result.uri,
      url: result.url,
      verifiedAttempts: result.verifiedAttempts,
      message: `Posted to @${result.handle} (verified in ${result.verifiedAttempts} attempt${result.verifiedAttempts === 1 ? '' : 's'})`
    };
  } catch (err) {
    throw new Error(`postToBluesky: ${err?.message || String(err)}`);
  }
}

// ============================================================================
// Exports
// ============================================================================

module.exports = {
  postToBluesky,
  // Internal exports for testing/debugging
  postText,
  postWithAudit,
  verifyTopPost,
  loginAgent,
  loadCreds,
  formatPreview
};