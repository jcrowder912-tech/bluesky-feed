'use strict';

const fs = require('fs');
const path = require('path');
const { BskyAgent } = require('@atproto/api');

// ============================================================================
// Configuration & Constants
// ============================================================================

const WORKSPACE_ROOT = path.resolve(__dirname, '..');
const CREDS_CANDIDATES = [
  path.join(WORKSPACE_ROOT, 'bluesky-creds.json'),
  path.join(WORKSPACE_ROOT, '..', 'bluesky-creds.json'),
  'C:/Users/Jeff/Samwell-Home/credentials/bluesky.json'
];

const CHAT_AUD = 'did:web:api.bsky.chat';
const CHAT_BASE = 'https://api.bsky.chat/xrpc';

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

function isDid(value) {
  return String(value || '').startsWith('did:');
}

async function resolveActorDid(agent, actor) {
  const value = String(actor || '').trim();
  if (!value) {
    throw new Error('Target handle or DID is required.');
  }

  if (isDid(value)) {
    return value;
  }

  const resolved = await agent.resolveHandle({ handle: value });
  const did = resolved?.data?.did;
  if (!did) {
    throw new Error(`Could not resolve handle: ${value}`);
  }
  return did;
}

async function getProfileBasics(agent, actor) {
  const profile = await agent.getProfile({ actor });
  return {
    did: profile?.data?.did || actor,
    handle: profile?.data?.handle || actor,
    displayName: profile?.data?.displayName || null
  };
}

// ============================================================================
// Chat API Helpers
// ============================================================================

async function getChatServiceToken(agent, lxm) {
  const auth = await agent.com.atproto.server.getServiceAuth({ aud: CHAT_AUD, lxm });
  const token = auth?.data?.token;
  if (!token) {
    throw new Error(`No chat service token returned for ${lxm}`);
  }
  return token;
}

async function chatApiCall(agent, pathname, lxm, body) {
  const token = await getChatServiceToken(agent, lxm);
  const res = await fetch(`${CHAT_BASE}/${pathname}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json'
    },
    body: body ? JSON.stringify(body) : undefined
  });

  const raw = await res.text();
  let json = null;
  try {
    json = raw ? JSON.parse(raw) : null;
  } catch {
    // Preserve raw response for troubleshooting
  }

  if (!res.ok) {
    throw new Error(`${lxm} failed (${res.status}): ${raw || '(no response body)'}`);
  }

  return json;
}

async function getConvoAvailability(agent, targetDid) {
  const membersParam = encodeURIComponent(targetDid);
  const res = await chatApiCall(
    agent,
    `chat.bsky.convo.getConvoAvailability?members=${membersParam}`,
    'chat.bsky.convo.getConvoAvailability'
  );
  return res || { canChat: false };
}

function formatConvoStatus(status) {
  return status || 'active';
}

// ============================================================================
// Main Tool Export
// ============================================================================

/**
 * Check if direct messages are available with a given user.
 * 
 * Resolves handle to DID, checks chat availability with Bluesky,
 * and returns detailed availability information.
 *
 * @param {object} params - Tool parameters
 * @param {string} params.handle - Target handle (with or without .bsky.social)
 * @returns {object} { available: boolean, recipient, convo, reason }
 * @throws {Error} If handle invalid or API call fails
 */
async function checkDmAvailability(params) {
  const { handle } = params || {};

  // ---- Validation ----
  if (!handle || typeof handle !== 'string') {
    throw new Error('checkDmAvailability: handle parameter is required and must be a string.');
  }

  const cleanHandle = String(handle).trim();
  if (!cleanHandle) {
    throw new Error('checkDmAvailability: handle cannot be empty or whitespace-only.');
  }

  console.log(`[checkDmAvailability] Checking DM availability for @${cleanHandle}`);

  let agent;
  try {
    agent = await loginAgent();
  } catch (err) {
    throw new Error(`checkDmAvailability: Authentication failed. ${err?.message || String(err)}`);
  }

  try {
    // ---- Resolve target ----
    const targetDid = await resolveActorDid(agent, cleanHandle);
    const target = await getProfileBasics(agent, targetDid);

    console.log(`[checkDmAvailability] Resolved @${target.handle} (${target.did})`);

    // ---- Check availability ----
    const availability = await getConvoAvailability(agent, targetDid);

    console.log(
      `[checkDmAvailability] Chat available: ${availability.canChat ? 'yes' : 'no'}` +
      (availability.convo ? ` (status: ${availability.convo.status})` : '')
    );

    return {
      available: availability.canChat,
      recipient: {
        handle: target.handle,
        did: target.did,
        displayName: target.displayName || null
      },
      convo: availability.convo
        ? {
            id: availability.convo.id,
            status: formatConvoStatus(availability.convo.status),
            unreadCount: availability.convo.unreadCount || 0
          }
        : null,
      reason: availability.canChat
        ? 'DMs are available'
        : 'DMs unavailable (mutual follows or chat settings required)',
      message: availability.canChat
        ? `Can send DM to @${target.handle}`
        : `Cannot send DM to @${target.handle}: chat is unavailable`
    };
  } catch (err) {
    throw new Error(`checkDmAvailability: ${err?.message || String(err)}`);
  }
}

// ============================================================================
// Exports
// ============================================================================

module.exports = {
  checkDmAvailability,
  // Internal exports for testing/debugging
  resolveActorDid,
  getProfileBasics,
  getConvoAvailability,
  loginAgent,
  loadCreds
};