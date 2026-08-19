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

function formatPreview(text, max = 120) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

// ============================================================================
// Notification Processing
// ============================================================================

function buildNotificationDetail(notification, agent) {
  const n = notification;
  const handle = n.author?.handle || n.author?.did || 'unknown';
  const displayName = n.author?.displayName || '';
  const reason = String(n.reason || '').toLowerCase();
  
  let detail = '';
  
  if (reason === 'like') {
    const rkey = extractPostRkey(n.reasonSubject || '');
    detail = rkey
      ? `liked your post: https://bsky.app/profile/${agent.session.handle}/post/${rkey}`
      : 'liked your post';
  } else if (reason === 'repost') {
    const rkey = extractPostRkey(n.reasonSubject || '');
    detail = rkey
      ? `reposted your post: https://bsky.app/profile/${agent.session.handle}/post/${rkey}`
      : 'reposted your post';
  } else if (reason === 'follow') {
    detail = 'followed you';
  } else if (reason === 'mention' || reason === 'reply' || reason === 'quote') {
    const text = n.record?.text ? formatPreview(n.record.text, 120) : '';
    const rkey = extractPostRkey(n.uri || '');
    const postUrl = rkey ? `https://bsky.app/profile/${handle}/post/${rkey}` : '';
    const actionWord = 
      reason === 'mention' ? 'mentioned you' : 
      reason === 'reply' ? 'replied to you' : 
      'quoted you';
    detail = [actionWord, text ? `"${text}"` : '', postUrl ? `post: ${postUrl}` : ''].filter(Boolean).join(' — ');
  } else {
    detail = reason || 'unknown';
  }
  
  return {
    author: {
      handle,
      displayName,
      did: n.author?.did || null,
      avatar: n.author?.avatar || null
    },
    reason,
    isRead: n.isRead,
    indexedAt: n.indexedAt || new Date().toISOString(),
    detail,
    uri: n.uri || null,
    reasonSubject: n.reasonSubject || null
  };
}

// ============================================================================
// Main Tool Export
// ============================================================================

/**
 * Fetch recent notifications from Bluesky.
 * 
 * Retrieves mentions, replies, quotes, likes, reposts, and follows.
 * Returns structured notification data with metadata and details.
 *
 * @param {object} params - Tool parameters
 * @param {number} [params.limit] - Number of notifications to fetch (1-50, default 20)
 * @returns {object} { unreadCount, totalCount, notifications: Array, checkedAt }
 * @throws {Error} If credentials missing or API call fails
 */
async function getNotifications(params) {
  const limit = params?.limit || 20;
  
  // Validate limit
  if (!Number.isFinite(limit) || limit < 1 || limit > 50) {
    throw new Error('getNotifications: limit must be a number between 1 and 50.');
  }

  console.log(`[getNotifications] Fetching up to ${limit} notifications`);

  let agent;
  try {
    agent = await loginAgent();
  } catch (err) {
    throw new Error(`getNotifications: Authentication failed. ${err?.message || String(err)}`);
  }

  try {
    const cappedLimit = Math.min(Math.max(1, Math.floor(limit)), 50);
    const res = await agent.listNotifications({ limit: cappedLimit });
    const notifications = res?.data?.notifications || [];
    const checkedAt = new Date().toISOString();

    const unreadCount = notifications.filter((n) => !n.isRead).length;

    // Process notifications with detailed info
    const processedNotifications = notifications.map((n) => buildNotificationDetail(n, agent));

    console.log(`[getNotifications] Fetched ${notifications.length} notifications (${unreadCount} unread)`);

    return {
      checkedAt,
      unreadCount,
      totalCount: notifications.length,
      notifications: processedNotifications,
      handle: agent.session?.handle || 'unknown'
    };
  } catch (err) {
    throw new Error(`getNotifications: ${err?.message || String(err)}`);
  }
}

// ============================================================================
// Exports
// ============================================================================

module.exports = {
  getNotifications,
  // Internal exports for testing/debugging
  buildNotificationDetail,
  loginAgent,
  loadCreds,
  formatPreview
};