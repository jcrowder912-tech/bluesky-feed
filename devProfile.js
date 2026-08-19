'use strict';

const { createProfileScorer } = require('./attieProfile.js');

const devProfileConfig = {
  clusterWeights: { dev: 60, comedy: 5 },
  influencerWeight: 15,
  trendingWeight: 20
};

const devAttieMeta = {
  attieClusterFocus: ['dev'],
  attieTrendingBoost: 1.5,
  attieInfluencerBoost: 1.1
};

module.exports = {
  devProfileConfig,
  devAttieMeta,
  applyDevProfile: createProfileScorer(devProfileConfig, devAttieMeta)
};
