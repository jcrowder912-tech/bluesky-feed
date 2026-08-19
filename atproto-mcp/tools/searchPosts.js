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
// Utilities
// ============================================================================

function extractPostRkey(uri) {
  const parts = String(uri || '').split('/');
  return parts[parts.length - 1] || null;
}

function formatPreview(text, max = 180) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

// ============================================================================
// Post Processing
// ============================================================================

function buildPostResult(postItem) {
  const post = postItem?.post || postItem;
  const author = post?.author || {};
  const record = post?.record || {};
  const uri = post?.uri || '';
  const rkey = extractPostRkey(uri);
  
  const handle = author?.handle || 'unknown';
  const displayName = author?.displayName || '';
  const authorLabel = displayName ? `@${handle} (${displayName})` : `@${handle}`;

  const postUrl = rkey ? `https://bsky.app/profile/${handle}/post/${rkey}` : '';
  const text = String(record?.text || '').trim();
  const preview = formatPreview(text, 180);

  return {
    author: {
      handle,
      displayName,
      did: author?.did || null,
      avatar: author?.avatar || null
    },
    text,
    preview,
    uri,
    url: postUrl,
    indexedAt: post?.indexedAt || new Date().toISOString(),
    likeCount: post?.likeCount || 0,
    replyCount: post?.replyCount || 0,
    repostCount: post?.repostCount || 0,
    language: record?.langs?.[0] || null
  };
}

// ============================================================================
// Main Tool Export
// ============================================================================

/**
 * Search Bluesky posts by keyword, handle, or hashtag.
 * 
 * Supports various search query formats:
 * - "keyword" or "multi word" — search by text content
 * - "from:handle" — search posts by a specific user
 * - "#hashtag" — search by hashtag
 * - "lang:en" — filter by language
 *
 * @param {object} params - Tool parameters
 * @param {string} params.query - Search query (required)
 * @param {number} [params.limit] - Results to return (1-50, default 10)
 * @returns {object} { query, limit, posts: Array, totalCount }
 * @throws {Error} If query invalid or API call fails
 */
async function searchPosts(params) {
  const { query, limit } = params || {};

  // ---- Validation ----
  if (!query || typeof query !== 'string') {
    throw new Error('searchPosts: query parameter is required and must be a string.');
  }

  const cleanQuery = String(query).trim();
  if (!cleanQuery) {
    throw new Error('searchPosts: query cannot be empty or whitespace-only.');
  }

  if (cleanQuery.length > 300) {
    throw new Error('searchPosts: query exceeds 300 character limit.');
  }

  const cappedLimit = Math.min(Math.max(Number.isFinite(limit) ? Math.floor(limit) : 10, 1), 50);

  console.log(`[searchPosts] Searching for: "${cleanQuery}" (limit: ${cappedLimit})`);

  let agent;
  try {
    agent = await loginAgent();
  } catch (err) {
    throw new Error(`searchPosts: Authentication failed. ${err?.message || String(err)}`);
  }

  try {
    // ---- Search posts ----
    const res = await agent.app.bsky.feed.searchPosts({
      q: cleanQuery,
      limit: cappedLimit
    });
    const posts = res?.data?.posts || [];

    console.log(`[searchPosts] Found ${posts.length} posts`);

    // ---- Process results ----
    const processedPosts = posts.map((item) => buildPostResult(item));

    return {
      query: cleanQuery,
      limit: cappedLimit,
      posts: processedPosts,
      totalCount: posts.length,
      message: posts.length > 0
        ? `Found ${posts.length} post${posts.length === 1 ? '' : 's'} matching "${cleanQuery}"`
        : `No posts found matching "${cleanQuery}"`
    };
  } catch (err) {
    throw new Error(`searchPosts: ${err?.message || String(err)}`);
  }
}

// ============================================================================
// Exports
// ============================================================================

module.exports = {
  searchPosts,
  // Internal exports for testing/debugging
  buildPostResult,
  loginAgent,
  loadCreds,
  formatPreview
};
