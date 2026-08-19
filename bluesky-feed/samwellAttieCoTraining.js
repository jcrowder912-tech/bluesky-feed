'use strict';

// Distributed co-training loop. Samwell and Attie each contribute corrections through shared
// latent factors; gradients are tiny and capped so the two models co-evolve rather than oscillate.

const fs = require('node:fs');
const path = require('node:path');

const SHADOW_PATH = process.env.SAMWELL_SHADOW_PATH ||
  path.join(__dirname, 'logs', 'attie-shadow.json');

const MAX_GRADIENT = Number(process.env.SAMWELL_MAX_GRADIENT || 0.05);
const MAX_COEF_CHANGE = Number(process.env.SAMWELL_MAX_COEF_CHANGE || 0.05);
// Lets a zero-valued coefficient still move; without it 5% of 0 is always 0.
const COEF_BOOTSTRAP = Number(process.env.SAMWELL_COEF_BOOTSTRAP || 0.1);

const FACTOR_TO_FEATURE = {
  clusterOverlap: 'clusterMatches',
  trendingOverlap: 'trendingMatches',
  influencerOverlap: 'influencerMatches',
  predictiveSimilarity: 'attieDelta',
  sharedSignalStrength: 'baseScore'
};

function clampUnit(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-1, Math.min(1, n));
}

function clampGradient(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-MAX_GRADIENT, Math.min(MAX_GRADIENT, n));
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

// Cosine similarity over the union of keys; absent keys count as 0.
function cosineOverKeys(a = {}, b = {}) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  if (!keys.size) return 0;

  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const key of keys) {
    const x = num(a[key]);
    const y = num(b[key]);
    dot += x * y;
    na += x * x;
    nb += y * y;
  }

  const denom = Math.sqrt(na) * Math.sqrt(nb);
  if (!denom) return 0;
  return clampUnit(dot / denom);
}

function coefficientRecord(samwellInsights) {
  const out = {};
  for (const item of samwellInsights?.predictiveCoefficients || []) {
    if (item?.name) out[item.name] = num(item.strength);
  }
  return out;
}

// Projects Attie's domain strengths onto the predictor's feature names so the two are comparable.
function attieFeatureProjection(attieInsights) {
  const clusters = Object.values(attieInsights?.clusters || {});
  const trending = Object.values(attieInsights?.trending || {});
  const influencers = Object.values(attieInsights?.influencers || {});
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + num(b), 0) / arr.length : 0);

  return {
    clusterMatches: clampUnit(avg(clusters)),
    trendingMatches: clampUnit(avg(trending)),
    influencerMatches: clampUnit(avg(influencers)),
    attieDelta: clampUnit(num(attieInsights?.influencerDensity))
  };
}

function deriveSharedLatentFactors(samwellInsights, attieInsights) {
  if (!samwellInsights || !attieInsights?.available) {
    return {
      applied: false,
      reason: attieInsights?.available ? 'no samwell insights' : 'no attie signals',
      factors: {},
      generatedAt: new Date().toISOString()
    };
  }

  const sharedValues = Object.values(samwellInsights.sharedSignals || {});
  const sharedSignalStrength = sharedValues.length
    ? clampUnit(sharedValues.reduce((a, b) => a + num(b), 0) / sharedValues.length)
    : 0;

  const factors = {
    clusterOverlap: cosineOverKeys(samwellInsights.clusters, attieInsights.clusters),
    trendingOverlap: cosineOverKeys(samwellInsights.trending, attieInsights.trending),
    influencerOverlap: cosineOverKeys(samwellInsights.influencers, attieInsights.influencers),
    predictiveSimilarity: cosineOverKeys(coefficientRecord(samwellInsights), attieFeatureProjection(attieInsights)),
    sharedSignalStrength
  };

  const values = Object.values(factors);
  const coherence = values.length ? clampUnit(values.reduce((a, b) => a + b, 0) / values.length) : 0;

  return {
    applied: true,
    factors,
    coherence: Number(coherence.toFixed(4)),
    generatedAt: new Date().toISOString()
  };
}

const gradientCache = new WeakMap();

function computeCrossAgentGradients(latentFactorProfile, requestContext = null, metaOptions = {}) {
  if (requestContext && gradientCache.has(requestContext)) {
    return gradientCache.get(requestContext);
  }

  // Meta layer may damp gradients when the loop is saturated.
  const gradientMultiplier = Number.isFinite(metaOptions.gradientMultiplier) ? metaOptions.gradientMultiplier : 1;

  if (!latentFactorProfile?.applied) {
    const inert = {
      applied: false,
      reason: latentFactorProfile?.reason || 'no latent factors',
      gradients: {},
      featureGradients: {}
    };
    if (requestContext) gradientCache.set(requestContext, inert);
    return inert;
  }

  const gradients = {};
  const featureGradients = {};

  for (const [name, value] of Object.entries(latentFactorProfile.factors)) {
    // Agreement pushes the factor up; sharp divergence pushes it down.
    const gradient = clampGradient(num(value) * MAX_GRADIENT * gradientMultiplier);
    gradients[name] = Number(gradient.toFixed(6));

    const feature = FACTOR_TO_FEATURE[name];
    if (feature) featureGradients[feature] = gradients[name];
  }

  const result = {
    applied: true,
    gradients,
    featureGradients,
    coherence: latentFactorProfile.coherence,
    maxGradient: MAX_GRADIENT
  };

  if (requestContext) gradientCache.set(requestContext, result);
  return result;
}

function updateSamwellModel(predictiveModel, gradients, options = {}) {
  if (!predictiveModel?.trained || !gradients?.applied) {
    return {
      updated: false,
      reason: predictiveModel?.trained ? 'no gradients' : 'model untrained',
      model: predictiveModel,
      deltas: {}
    };
  }

  const names = predictiveModel.featureNames || [];
  const before = predictiveModel.coefficients.slice();
  const coefficients = before.slice();
  const deltas = {};

  // Same absolute ceiling training uses; without it, repeated agreement compounds without bound.
  const { COEFFICIENT_CAP } = require('./samwellPredictor.js');
  // Meta layer may slow the update rate when the fast loop is volatile.
  const learningRate = Number.isFinite(options.learningRate) ? options.learningRate : 1;

  for (const [feature, gradient] of Object.entries(gradients.featureGradients)) {
    const index = names.indexOf(feature);
    if (index === -1) continue;

    const current = num(coefficients[index]);
    const allowance = Math.max(Math.abs(current), COEF_BOOTSTRAP) * MAX_COEF_CHANGE * learningRate;
    const delta = Math.max(-allowance, Math.min(allowance, num(gradient) * learningRate));
    const next = Math.max(-COEFFICIENT_CAP, Math.min(COEFFICIENT_CAP, current + delta));

    coefficients[index] = next;
    deltas[feature] = Number((next - current).toFixed(6));
  }

  const model = {
    ...predictiveModel,
    coefficients,
    coTrainedAt: new Date().toISOString(),
    coTrainingCycles: num(predictiveModel.coTrainingCycles) + 1
  };

  if (options.persist !== false) {
    const { savePredictiveModel } = require('./samwellPredictor.js');
    savePredictiveModel(model);
  }

  return { updated: true, model, deltas, before };
}

function readShadow() {
  if (!fs.existsSync(SHADOW_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(SHADOW_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function updateAttieShadowModel(attieSignals, gradients, options = {}) {
  if (!attieSignals || !gradients?.applied) {
    return { updated: false, reason: gradients?.applied ? 'no attie signals' : 'no gradients', shadow: readShadow() };
  }

  const previous = readShadow();
  const g = gradients.gradients;

  const adjust = (map, gradient) => {
    const out = { ...(map || {}) };
    for (const key of Object.keys(out)) {
      out[key] = clampUnit(num(out[key]) + num(gradient));
    }
    return out;
  };

  const baseClusters = previous?.clusterStrengths || Object.fromEntries(
    (attieSignals.clusters || []).map((c) => [c?.id || c?.label, 1]).filter(([k]) => k)
  );
  const baseTrending = previous?.trendingStrengths || Object.fromEntries(
    (attieSignals.trending || []).map((t) => [t?.topic || t, 1]).filter(([k]) => k)
  );

  const shadow = {
    version: num(previous?.version) + 1,
    updatedAt: new Date().toISOString(),
    clusterStrengths: adjust(baseClusters, g.clusterOverlap),
    trendingStrengths: adjust(baseTrending, g.trendingOverlap),
    influencerDensity: clampUnit(num(previous?.influencerDensity ?? 0) + num(g.influencerOverlap)),
    coherence: gradients.coherence,
    // Attie exposes no write API; this shadow stays local and never syncs upstream.
    localOnly: true
  };

  const deltas = {
    clusters: Object.fromEntries(Object.keys(shadow.clusterStrengths).map((k) => [
      k, Number((num(shadow.clusterStrengths[k]) - num(baseClusters[k])).toFixed(6))
    ])),
    trending: Object.fromEntries(Object.keys(shadow.trendingStrengths).map((k) => [
      k, Number((num(shadow.trendingStrengths[k]) - num(baseTrending[k])).toFixed(6))
    ])),
    influencerDensity: Number((shadow.influencerDensity - num(previous?.influencerDensity ?? 0)).toFixed(6))
  };

  if (options.persist !== false) {
    try {
      fs.mkdirSync(path.dirname(SHADOW_PATH), { recursive: true });
      fs.writeFileSync(SHADOW_PATH, JSON.stringify(shadow, null, 2), 'utf8');
    } catch (err) {
      console.warn(`Attie shadow save failed: ${err?.message || err}`);
    }
  }

  return { updated: true, shadow, deltas, previous };
}

const mergeCache = new WeakMap();

function mergeShadowAttie(attieSignals, attieShadowModel, requestContext = null) {
  if (requestContext && mergeCache.has(requestContext)) {
    return mergeCache.get(requestContext);
  }

  if (!attieSignals || !attieShadowModel) {
    if (requestContext) mergeCache.set(requestContext, attieSignals);
    return attieSignals;
  }

  const merged = {
    ...attieSignals,
    clusters: (attieSignals.clusters || []).map((cluster) => {
      const id = cluster?.id || cluster?.label;
      const strength = attieShadowModel.clusterStrengths?.[id];
      return Number.isFinite(strength) ? { ...cluster, weight: strength } : cluster;
    }),
    trending: (attieSignals.trending || []).map((topic) => {
      const key = topic?.topic || topic;
      const strength = attieShadowModel.trendingStrengths?.[key];
      return Number.isFinite(strength) ? { ...topic, score: strength } : topic;
    }),
    shadow: {
      version: attieShadowModel.version,
      influencerDensity: attieShadowModel.influencerDensity,
      coherence: attieShadowModel.coherence
    }
  };

  if (requestContext) mergeCache.set(requestContext, merged);
  return merged;
}

function resetCoTraining() {
  let removed = false;
  try {
    if (fs.existsSync(SHADOW_PATH)) {
      fs.unlinkSync(SHADOW_PATH);
      removed = true;
    }
  } catch (err) {
    console.warn(`Shadow reset failed: ${err?.message || err}`);
  }
  return { removed, path: SHADOW_PATH };
}

module.exports = {
  SHADOW_PATH,
  MAX_GRADIENT,
  MAX_COEF_CHANGE,
  FACTOR_TO_FEATURE,
  deriveSharedLatentFactors,
  computeCrossAgentGradients,
  updateSamwellModel,
  updateAttieShadowModel,
  mergeShadowAttie,
  readShadow,
  resetCoTraining
};
