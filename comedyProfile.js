'use strict';

const { createProfileScorer } = require('./attieProfile.js');

const comedyProfileConfig = {
  clusterWeights: { comedy: 60, dev: 5 },
  influencerWeight: 12,
  trendingWeight: 8
};

const comedyAttieMeta = {
  attieClusterFocus: ['comedy'],
  attieTrendingBoost: 0.8,
  attieInfluencerBoost: 1.2
};

module.exports = {
  comedyProfileConfig,
  comedyAttieMeta,
  applyComedyProfile: createProfileScorer(comedyProfileConfig, comedyAttieMeta)
};
