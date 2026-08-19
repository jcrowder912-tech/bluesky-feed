'use strict';

const { createProfileScorer } = require('./attieProfile.js');

const velvetProfileConfig = {
  clusterWeights: { comedy: 20, dev: 10, velvet: 70 },
  influencerWeight: 25,
  trendingWeight: 10
};

const velvetAttieMeta = {
  attieClusterFocus: ['velvet'],
  attieTrendingBoost: 0.9,
  attieInfluencerBoost: 1.6
};

module.exports = {
  velvetProfileConfig,
  velvetAttieMeta,
  applyVelvetProfile: createProfileScorer(velvetProfileConfig, velvetAttieMeta)
};
