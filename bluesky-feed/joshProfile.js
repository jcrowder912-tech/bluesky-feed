'use strict';

const { createProfileScorer } = require('./attieProfile.js');
const { applyJoshFallbackBoost } = require('./joshFallbackBoost.js');

const joshProfileConfig = {
  clusterWeights: {
    food: 39,
    animals: 34,
    fall: 29,
    music: 29,
    nostalgia: 22,
    comedy: -15,
    dev: 5
  },
  influencerWeight: 7,
  trendingWeight: 14
};

const joshAttieMeta = {
  attieClusterFocus: ['food', 'animals', 'fall', 'music', 'nostalgia'],
  attieTrendingBoost: 1.15,
  attieInfluencerBoost: 0.95,
  fallbackBoost: applyJoshFallbackBoost
};

module.exports = {
  joshProfileConfig,
  joshAttieMeta,
  applyJoshProfile: createProfileScorer(joshProfileConfig, joshAttieMeta),
  applyJoshFallbackBoost
};
