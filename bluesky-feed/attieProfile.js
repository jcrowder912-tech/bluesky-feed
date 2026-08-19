'use strict';

// Factory for per-feed scoring profiles. Dynamic Attie weights layer over the static profile,
// which remains the fallback when signals are absent.

const attieConfig = require('./attieConfig.js');
const { dynamicAttieWeights } = require('./attieCoGenerator.js');

function mergeStatic(overrides = {}) {
  return {
    ...attieConfig,
    ...overrides,
    clusterWeights: { ...attieConfig.clusterWeights, ...(overrides.clusterWeights || {}) }
  };
}

function createProfileScorer(overrides = {}, attieMeta = {}) {
  const staticConfig = mergeStatic(overrides);

  // Weights depend only on the signals object, so cache per signals identity.
  let cacheKey = null;
  let cachedConfig = staticConfig;

  function resolveConfig(attieSignals) {
    if (!attieSignals) return staticConfig;
    if (cacheKey === attieSignals) return cachedConfig;

    const dynamic = dynamicAttieWeights(attieSignals, attieMeta, staticConfig);
    cacheKey = attieSignals;
    cachedConfig = {
      ...staticConfig,
      clusterWeights: dynamic.clusterWeights,
      trendingWeight: dynamic.trendingWeight,
      influencerWeight: dynamic.influencerWeight
    };
    return cachedConfig;
  }

  function scoreWithProfile(post, baseScore, attieSignals) {
    const { integrateAttieSignalsIntoRanking } = require('./attieRanking.js');
    const fallbackBoost = attieMeta?.fallbackBoost || null;
    return integrateAttieSignalsIntoRanking(post, baseScore, attieSignals, resolveConfig(attieSignals), fallbackBoost);
  }

  scoreWithProfile.staticConfig = staticConfig;
  scoreWithProfile.attieMeta = attieMeta;
  scoreWithProfile.resolveConfig = resolveConfig;

  // Returns a request-scoped scorer using autotuned weights, memoized for that request.
  scoreWithProfile.withOverrides = function withOverrides(autotuned) {
    if (!autotuned) return scoreWithProfile;

    const merged = {
      ...staticConfig,
      clusterWeights: autotuned.clusterWeights || staticConfig.clusterWeights,
      trendingWeight: Number.isFinite(autotuned.trendingWeight) ? autotuned.trendingWeight : staticConfig.trendingWeight,
      influencerWeight: Number.isFinite(autotuned.influencerWeight) ? autotuned.influencerWeight : staticConfig.influencerWeight
    };

    function tunedScorer(post, baseScore, attieSignals) {
      const { integrateAttieSignalsIntoRanking } = require('./attieRanking.js');
      return integrateAttieSignalsIntoRanking(post, baseScore, attieSignals, merged);
    }

    tunedScorer.staticConfig = staticConfig;
    tunedScorer.attieMeta = attieMeta;
    tunedScorer.resolvedConfig = merged;
    tunedScorer.withOverrides = scoreWithProfile.withOverrides;
    tunedScorer.withPredictions = scoreWithProfile.withPredictions;
    return tunedScorer;
  };

  // Wraps any scorer so the final score is scaled by the model's predicted engagement.
  // Predictions are memoized per post for the life of the returned scorer (one request).
  scoreWithProfile.withPredictions = function withPredictions(context = {}) {
    const base = context.scorer || scoreWithProfile;
    if (!context.enabled) return base;

    const { featurizePost, predictEngagement } = require('./samwellPredictor.js');
    const { predictiveBoost } = require('./samwellAutotune.js');
    const cache = new Map();
    const model = context.model;

    function predictedFor(post, entry) {
      const key = post?.uri || post;
      if (cache.has(key)) return cache.get(key);
      const features = featurizePost(entry || { post }, {
        attieSignals: context.attieSignals,
        authorCounts: context.authorCounts,
        totalPosts: context.totalPosts,
        sourceId: context.sourceId
      });
      const predicted = predictEngagement(features, model);
      cache.set(key, predicted);
      return predicted;
    }

    function predictiveScorer(post, baseScore, attieSignals) {
      const score = base(post, baseScore, attieSignals);
      const predicted = predictedFor(post, { post, baseScore, attieDelta: score - baseScore });
      return Math.round(score * predictiveBoost(predicted));
    }

    predictiveScorer.staticConfig = staticConfig;
    predictiveScorer.attieMeta = attieMeta;
    predictiveScorer.predictions = cache;
    predictiveScorer.predictedFor = predictedFor;
    predictiveScorer.withOverrides = scoreWithProfile.withOverrides;
    predictiveScorer.withPredictions = scoreWithProfile.withPredictions;
    predictiveScorer.withUnifiedWeights = scoreWithProfile.withUnifiedWeights;
    return predictiveScorer;
  };

  // Applies the merged dynamic + autotuned + cross-feed weight set. Cross-feed influence is
  // applied last, after predictiveBoost, so it modulates the fully blended score.
  scoreWithProfile.withUnifiedWeights = function withUnifiedWeights(unified, context = {}) {
    if (!unified) return context.scorer || scoreWithProfile;

    const base = context.scorer || scoreWithProfile;
    const merged = {
      ...staticConfig,
      clusterWeights: unified.clusterWeights || staticConfig.clusterWeights,
      trendingWeight: Number.isFinite(unified.trendingWeight) ? unified.trendingWeight : staticConfig.trendingWeight,
      influencerWeight: Number.isFinite(unified.influencerWeight) ? unified.influencerWeight : staticConfig.influencerWeight
    };

    const crossMultiplier = Number.isFinite(unified.predictiveMultiplier) ? unified.predictiveMultiplier : 1;
    const usePredictive = typeof base.predictedFor === 'function';

    function unifiedScorer(post, baseScore, attieSignals) {
      const { integrateAttieSignalsIntoRanking } = require('./attieRanking.js');
      let score = integrateAttieSignalsIntoRanking(post, baseScore, attieSignals, merged);

      if (usePredictive) {
        const { predictiveBoost } = require('./samwellAutotune.js');
        const predicted = base.predictedFor(post, { post, baseScore, attieDelta: score - baseScore });
        score *= predictiveBoost(predicted);
      }

      return Math.round(score * crossMultiplier);
    }

    unifiedScorer.staticConfig = staticConfig;
    unifiedScorer.attieMeta = attieMeta;
    unifiedScorer.resolvedConfig = merged;
    unifiedScorer.unified = unified;
    unifiedScorer.predictedFor = base.predictedFor;
    unifiedScorer.withOverrides = scoreWithProfile.withOverrides;
    unifiedScorer.withPredictions = scoreWithProfile.withPredictions;
    unifiedScorer.withUnifiedWeights = scoreWithProfile.withUnifiedWeights;
    return unifiedScorer;
  };

  return scoreWithProfile;
}

module.exports = { createProfileScorer, mergeStatic };
