'use strict';

// Registry of every public feed Samwell publishes. Add an entry here to add a feed.

const { applyJoshProfile, joshAttieMeta, applyJoshFallbackBoost } = require('./joshProfile.js');
const { applyDevProfile, devAttieMeta } = require('./devProfile.js');
const { applyHybridProfile, hybridAttieMeta } = require('./hybridProfile.js');
const { applyVelvetProfile, velvetAttieMeta } = require('./velvetProfile.js');

const { fetchJoshCandidates } = require('./joshCandidates.js');
const { fetchDevCandidates } = require('./devCandidates.js');
const { fetchVelvetCandidates } = require('./velvetCandidates.js');
const { fetchHybridCandidates } = require('./hybridCandidates.js');

const samwellFeeds = [
  {
    id: 'samwell-comedy',
    displayName: "Josh's Feed by Samwell",
    description: "Pasta, Puppies, Fall Vibes, and 80’s Music — curated by Samwell for Josh.",
    scorer: applyJoshProfile,
    candidateSource: fetchJoshCandidates,
    fallbackBoost: applyJoshFallbackBoost,
    ...joshAttieMeta
  },
  {
    id: 'samwell-dev',
    displayName: 'Dev by Samwell',
    description: 'Developer and atproto posts ranked by Samwell + Attie.',
    scorer: applyDevProfile,
    candidateSource: fetchDevCandidates,
    ...devAttieMeta
  },
  {
    id: 'samwell-hybrid',
    displayName: 'Cars & Bids by Samwell',
    description: 'Curated Cars & Bids content — BMW, Porsche, Mercedes, exotics, auctions, and everything in between. Ranked by Samwell.',
    scorer: applyHybridProfile,
    candidateSource: fetchHybridCandidates,
    ...hybridAttieMeta
  },
  {
    id: 'velvetclaw-main',
    displayName: 'Velvet Claw by Samwell',
    description: 'The Velvet Claw feed, ranked by Samwell + Attie signals.',
    scorer: applyVelvetProfile,
    candidateSource: fetchVelvetCandidates,
    ...velvetAttieMeta
  }
];

const DEFAULT_FEED_ID = 'samwell-comedy';

function listFeedIds() {
  return samwellFeeds.map((feed) => feed.id);
}

// Bluesky sends ?feed= as an AT-URI; the rkey is the trailing segment and matches the feed id.
function resolveFeedId(raw) {
  const value = String(raw || '').trim();
  if (!value) return DEFAULT_FEED_ID;
  if (value.startsWith('at://')) return value.split('/').pop() || DEFAULT_FEED_ID;
  return value;
}

function getFeedById(raw) {
  const id = resolveFeedId(raw);
  return samwellFeeds.find((feed) => feed.id === id) || null;
}

module.exports = {
  samwellFeeds,
  DEFAULT_FEED_ID,
  listFeedIds,
  resolveFeedId,
  getFeedById
};
