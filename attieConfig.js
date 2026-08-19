'use strict';

// Central tuning point for Attie ranking weights. Adjust values here, not in the scoring functions.

module.exports = {
  clusterWeights: {
    comedy: -10,
    dev: 5,
    food: 10,
    animals: 10,
    fall: 10,
    music: 10,
    nostalgia: 10
  },
  influencerWeight: 10,
  trendingWeight: 12
};
