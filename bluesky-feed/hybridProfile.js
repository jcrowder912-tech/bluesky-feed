'use strict';

const { createProfileScorer } = require('./attieProfile.js');

// Balanced profile: keeps the default attieConfig weights.
const hybridProfileConfig = {};

const hybridAttieMeta = {
  attieClusterFocus: [],
  attieTrendingBoost: 1,
  attieInfluencerBoost: 1
};

module.exports = {
  hybridProfileConfig,
  hybridAttieMeta,
  applyHybridProfile: createProfileScorer(hybridProfileConfig, hybridAttieMeta)
};
