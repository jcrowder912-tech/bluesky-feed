'use strict';

// Serverless entry point. Reuses the same request handler as the local HTTP server.

const { BskyAgent } = require('@atproto/api');
const { createFeedHandler } = require('../samwellFeedServer.js');
const { getAttieSignals } = require('../attieBridge.js');

let cached = null;

async function getContext() {
  if (cached) return cached;

  const identifier = process.env.BLUESKY_IDENTIFIER;
  const password = process.env.BLUESKY_APP_PASSWORD;
  if (!identifier || !password) {
    throw new Error('Set BLUESKY_IDENTIFIER and BLUESKY_APP_PASSWORD in the deployment environment.');
  }

  const agent = new BskyAgent({ service: 'https://bsky.social' });
  await agent.login({ identifier, password });

  let attieSignals = null;
  try {
    attieSignals = await getAttieSignals(agent, agent.session.did);
  } catch {
    // Ranking still works without Attie signals.
  }

  cached = { handler: createFeedHandler({ agent, getAttieSignals: () => attieSignals }) };
  return cached;
}

module.exports = async (req, res) => {
  try {
    const { handler } = await getContext();
    await handler(req, res);
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: 'InternalError', message: err?.message || 'Feed handler failed.' }));
  }
};
