'use strict';

const { fetchSharedCandidates } = require('./sharedCandidateSource.js');
const { enrichCandidatesWithAttie } = require('./attieCoGenerator.js');

async function fetchHybridCandidates(agent, options = {}) {
  const shared = await fetchSharedCandidates(agent, options);

  const enriched = await enrichCandidatesWithAttie(
    shared.posts,
    options.attieSignals,
    options.feedDefinition || {},
    { agent, perSourceLimit: options.perSourceLimit }
  );

  const limit = Number(options.limit);
  const posts = Number.isFinite(limit) && limit > 0 ? enriched.posts.slice(0, limit) : enriched.posts;

  return {
    ...shared,
    posts,
    attieSourcesUsed: enriched.attieSourcesUsed,
    attieAdded: posts.length - shared.posts.length,
    errors: (shared.errors || []).concat(enriched.errors)
  };
}

module.exports = { fetchHybridCandidates };
