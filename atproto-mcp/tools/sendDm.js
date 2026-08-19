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

async function getConvoForMembers(agent, targetDid) {
  const membersParam = encodeURIComponent(targetDid);
  const res = await chatApiCall(
    agent,
    `chat.bsky.convo.getConvoForMembers?members=${membersParam}`,
    'chat.bsky.convo.getConvoForMembers'
  );
  return res?.convo || null;
}

// ============================================================================
// Main Tool Export
// ============================================================================

/**
 * Send a direct message via Bluesky chat.
 * 
 * Validates recipient availability, establishes or retrieves conversation,
 * and sends the message. Follows the same safety patterns as samwell.js.
 *
 * @param {object} params - Tool parameters
 * @param {string} params.handle - Target handle (with or without .bsky.social)
 * @param {string} params.text - Message content
 * @returns {object} { sent: true, convoId, messageId, sentAt, recipient }
 * @throws {Error} If handle invalid, chat unavailable, or send fails
 */
async function sendDm(params) {
  const { handle, text } = params || {};

  // ---- Validation ----
  if (!handle || typeof handle !== 'string') {
    throw new Error('sendDm: handle parameter is required and must be a string.');
  }

  if (!text || typeof text !== 'string') {
    throw new Error('sendDm: text parameter is required and must be a string.');
  }

  const cleanText = String(text).trim();
  if (!cleanText) {
    throw new Error('sendDm: text cannot be empty or whitespace-only.');
  }

  if (cleanText.length > 10000) {
    throw new Error('sendDm: message text exceeds 10000 character limit.');
  }

  console.log(`[sendDm] Sending DM to @${handle}`);

  let agent;
  try {
    agent = await loginAgent();
  } catch (err) {
    throw new Error(`sendDm: Authentication failed. ${err?.message || String(err)}`);
  }

  try {
    // ---- Resolve target ----
    const targetDid = await resolveActorDid(agent, handle);
    const target = await getProfileBasics(agent, targetDid);

    console.log(`[sendDm] Resolved @${target.handle} (${target.did})`);

    // ---- Check availability ----
    const availability = await getConvoAvailability(agent, targetDid);
    if (!availability.canChat) {
      throw new Error(
        `Cannot DM @${target.handle}. Bluesky chat is unavailable for this target. ` +
        'Mutual follows and chat availability are usually required.'
      );
    }

    // ---- Get or create conversation ----
    let convo = availability.convo || await getConvoForMembers(agent, targetDid);
    if (!convo?.id) {
      throw new Error(
        `Chat is available for @${target.handle}, but no conversation ID was returned.`
      );
    }

    console.log(`[sendDm] Conversation: ${convo.id} (status: ${convo.status || 'active'})`);

    // ---- Accept conversation if pending ----
    if (convo.status === 'request') {
      console.log(`[sendDm] Accepting pending conversation...`);
      await chatApiCall(
        agent,
        'chat.bsky.convo.acceptConvo',
        'chat.bsky.convo.acceptConvo',
        { convoId: convo.id }
      );
    }

    // ---- Send message ----
    const result = await chatApiCall(
      agent,
      'chat.bsky.convo.sendMessage',
      'chat.bsky.convo.sendMessage',
      {
        convoId: convo.id,
        message: { text: cleanText }
      }
    );

    if (!result?.id) {
      throw new Error('DM send failed: Bluesky did not return a message ID.');
    }

    console.log(
      `[sendDm] Message sent to @${target.handle} ` +
      `(msg: ${result.id}, convo: ${convo.id}, at: ${result.sentAt})`
    );

    return {
      sent: true,
      recipient: {
        handle: target.handle,
        did: target.did,
        displayName: target.displayName || null
      },
      convoId: convo.id,
      convoStatus: convo.status || 'active',
      messageId: result.id,
      sentAt: result.sentAt,
      textLength: cleanText.length,
      message: `DM sent to @${target.handle}`
    };
  } catch (err) {
    throw new Error(`sendDm: ${err?.message || String(err)}`);
  }
}

// ============================================================================
// Exports
// ============================================================================

module.exports = {
  sendDm,
  // Internal exports for testing/debugging
  resolveActorDid,
  getProfileBasics,
  getConvoAvailability,
  getConvoForMembers,
  loginAgent,
  loadCreds
};