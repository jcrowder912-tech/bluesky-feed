'use strict';

// Lightweight ridge-regression predictor. No external ML deps: features are standardized and the
// normal equations are solved directly, which is fine at this feature count.

const fs = require('node:fs');
const path = require('node:path');
const { computePerformanceScore } = require('./samwellMetrics.js');

const MODEL_PATH = process.env.SAMWELL_MODEL_PATH ||
  path.join(__dirname, 'logs', 'predictive-model.json');

const FEATURE_NAMES = [
  'clusterMatches',
  'trendingMatches',
  'influencerMatches',
  'baseScore',
  'attieDelta',
  'sourceId',
  'postLength',
  'mediaPresence',
  'timeOfDay',
  'authorFrequency'
];

const RIDGE_LAMBDA = Number(process.env.SAMWELL_RIDGE_LAMBDA || 1);
const COEFFICIENT_CAP = Number(process.env.SAMWELL_COEF_CAP || 2);
const MIN_TRAINING_ROWS = Number(process.env.SAMWELL_MIN_TRAINING_ROWS || 8);

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

// Stable string hash mapped into [0,1) so source identity is usable as a numeric feature.
function hashUnit(value) {
  const str = String(value || '');
  let hash = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 1000) / 1000;
}

function hasMedia(post) {
  const embed = post?.embed || post?.record?.embed;
  const type = String(embed?.$type || '');
  return /images|video|recordWithMedia/i.test(type) ? 1 : 0;
}

function timeOfDayBucket(post) {
  const raw = post?.indexedAt || post?.record?.createdAt;
  const date = raw ? new Date(raw) : new Date();
  const hour = Number.isFinite(date.getHours()) ? date.getHours() : 0;
  return Math.floor(hour / 6) / 3;
}

function matchesTerm(text, term) {
  const needle = String(term || '').trim();
  if (!needle) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|\\W)${escaped}(\\W|$)`, 'i').test(text);
}

function buildAuthorFrequency(entries) {
  const counts = new Map();
  for (const entry of entries || []) {
    const did = (entry?.post || entry)?.author?.did;
    if (did) counts.set(did, (counts.get(did) || 0) + 1);
  }
  return counts;
}

function featurizePost(entry, context = {}) {
  const post = entry?.post || entry || {};
  const signals = context.attieSignals || {};
  const text = String(post?.record?.text || post?.text || '');

  const clusters = signals.clusters || [];
  const trending = signals.trending || [];
  const influencers = signals.influencers || [];

  const clusterMatches = clusters.filter((c) => matchesTerm(text, c?.id || c?.label)).length;
  const trendingMatches = trending.filter((t) => matchesTerm(text, t?.topic || t)).length;

  const did = post?.author?.did;
  const handle = post?.author?.handle && post.author.handle.toLowerCase();
  const influencerMatches = influencers.some((i) =>
    (i?.did && i.did === did) || (i?.handle && handle && i.handle.toLowerCase() === handle)
  ) ? 1 : 0;

  const authorCounts = context.authorCounts;
  const total = context.totalPosts || 1;
  const authorFrequency = authorCounts && did ? (authorCounts.get(did) || 0) / total : 0;

  return [
    clamp(clusterMatches / 3, 0, 1),
    clamp(trendingMatches / 3, 0, 1),
    influencerMatches,
    clamp(Number(entry?.baseScore) / 100, 0, 1),
    clamp(Number(entry?.attieDelta) / 100, 0, 1),
    hashUnit(context.sourceId || ''),
    clamp(text.length / 300, 0, 1),
    hasMedia(post),
    timeOfDayBucket(post),
    clamp(authorFrequency, 0, 1)
  ];
}

function featurizeRanked(ranked, context = {}) {
  const authorCounts = buildAuthorFrequency(ranked);
  return (ranked || []).map((entry) => featurizePost(entry, {
    ...context,
    authorCounts,
    totalPosts: ranked.length || 1
  }));
}

function extractTrainingFeatures(entries) {
  const X = [];
  const y = [];

  for (const entry of entries || []) {
    // Stored metric entries carry a compact per-post feature snapshot.
    const rows = Array.isArray(entry?.postFeatures) ? entry.postFeatures : null;
    if (!rows || !rows.length) continue;

    const score = Number.isFinite(entry.performanceScore)
      ? entry.performanceScore
      : computePerformanceScore(entry.metrics || {});
    const label = clamp(score / 100, 0, 1);

    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== FEATURE_NAMES.length) continue;
      X.push(row.map((v) => clamp(v, -1, 1)));
      y.push(label);
    }
  }

  return { X, y, featureNames: FEATURE_NAMES };
}

function standardize(X) {
  const cols = FEATURE_NAMES.length;
  const means = new Array(cols).fill(0);
  const stds = new Array(cols).fill(0);

  for (const row of X) {
    for (let j = 0; j < cols; j += 1) means[j] += row[j];
  }
  for (let j = 0; j < cols; j += 1) means[j] /= X.length || 1;

  for (const row of X) {
    for (let j = 0; j < cols; j += 1) stds[j] += (row[j] - means[j]) ** 2;
  }
  for (let j = 0; j < cols; j += 1) {
    stds[j] = Math.sqrt(stds[j] / (X.length || 1)) || 1;
  }

  return { means, stds };
}

// Gaussian elimination with partial pivoting.
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => row.concat([b[i]]));

  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < n; r += 1) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) continue;
    [M[col], M[pivot]] = [M[pivot], M[col]];

    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const factor = M[r][col] / M[col][col];
      for (let c = col; c <= n; c += 1) M[r][c] -= factor * M[col][c];
    }
  }

  return M.map((row, i) => (Math.abs(row[i]) < 1e-12 ? 0 : row[n] / row[i]));
}

function trainPredictiveModel(X, y, options = {}) {
  const cols = FEATURE_NAMES.length;

  if (!Array.isArray(X) || X.length < MIN_TRAINING_ROWS) {
    return {
      trained: false,
      reason: `need ${MIN_TRAINING_ROWS} rows, have ${X?.length || 0}`,
      coefficients: new Array(cols).fill(0),
      intercept: 0,
      featureNames: FEATURE_NAMES
    };
  }

  const { means, stds } = standardize(X);
  const Z = X.map((row) => row.map((v, j) => (v - means[j]) / stds[j]));
  const meanY = y.reduce((a, b) => a + b, 0) / y.length;

  const ATA = Array.from({ length: cols }, () => new Array(cols).fill(0));
  const ATb = new Array(cols).fill(0);

  for (let i = 0; i < Z.length; i += 1) {
    const row = Z[i];
    const target = y[i] - meanY;
    for (let a = 0; a < cols; a += 1) {
      ATb[a] += row[a] * target;
      for (let b = 0; b < cols; b += 1) ATA[a][b] += row[a] * row[b];
    }
  }

  const lambda = Number.isFinite(options.lambda) ? options.lambda : RIDGE_LAMBDA;
  for (let d = 0; d < cols; d += 1) ATA[d][d] += lambda;

  const raw = solve(ATA, ATb);
  const coefficients = raw.map((c) => clamp(c, -COEFFICIENT_CAP, COEFFICIENT_CAP));

  const model = {
    trained: true,
    trainedAt: new Date().toISOString(),
    rows: X.length,
    lambda,
    featureNames: FEATURE_NAMES,
    means,
    stds,
    intercept: meanY,
    coefficients
  };

  if (options.persist !== false) savePredictiveModel(model);
  return model;
}

function savePredictiveModel(model) {
  try {
    fs.mkdirSync(path.dirname(MODEL_PATH), { recursive: true });
    fs.writeFileSync(MODEL_PATH, JSON.stringify(model, null, 2), 'utf8');
  } catch (err) {
    console.warn(`Model save failed: ${err?.message || err}`);
  }
  cachedModel = model;
  return model;
}

function neutralModel() {
  return {
    trained: false,
    reason: 'no model on disk',
    coefficients: new Array(FEATURE_NAMES.length).fill(0),
    intercept: 0.5,
    means: new Array(FEATURE_NAMES.length).fill(0),
    stds: new Array(FEATURE_NAMES.length).fill(1),
    featureNames: FEATURE_NAMES
  };
}

let cachedModel = null;

function loadPredictiveModel(options = {}) {
  if (cachedModel && !options.force) return cachedModel;
  if (!fs.existsSync(MODEL_PATH)) {
    cachedModel = neutralModel();
    return cachedModel;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));
    cachedModel = parsed?.coefficients?.length === FEATURE_NAMES.length ? parsed : neutralModel();
  } catch {
    cachedModel = neutralModel();
  }
  return cachedModel;
}

function predictEngagement(features, model = loadPredictiveModel()) {
  if (!Array.isArray(features) || features.length !== FEATURE_NAMES.length) return 0.5;
  if (!model?.trained) return 0.5;

  let sum = Number(model.intercept) || 0;
  for (let j = 0; j < features.length; j += 1) {
    const std = model.stds?.[j] || 1;
    const mean = model.means?.[j] || 0;
    sum += (model.coefficients[j] || 0) * ((features[j] - mean) / std);
  }
  return clamp(sum, 0, 1);
}

function resetPredictiveModel() {
  let removed = false;
  try {
    if (fs.existsSync(MODEL_PATH)) {
      fs.unlinkSync(MODEL_PATH);
      removed = true;
    }
  } catch (err) {
    console.warn(`Model reset failed: ${err?.message || err}`);
  }
  cachedModel = neutralModel();
  return { removed, path: MODEL_PATH };
}

function topFeatures(model = loadPredictiveModel(), count = 5) {
  if (!model?.trained) return [];
  return model.coefficients
    .map((value, index) => ({ name: FEATURE_NAMES[index], coefficient: Number(value.toFixed(4)) }))
    .sort((a, b) => Math.abs(b.coefficient) - Math.abs(a.coefficient))
    .slice(0, count);
}

function applyGradientAdjustments(model, featureGradients = {}, options = {}) {
  const { updateSamwellModel } = require('./samwellAttieCoTraining.js');
  return updateSamwellModel(model, { applied: true, featureGradients }, options);
}

function loadShadowAttie(attieSignals) {
  const { readShadow, mergeShadowAttie } = require('./samwellAttieCoTraining.js');
  const shadow = readShadow();
  if (!shadow) return attieSignals;
  return mergeShadowAttie(attieSignals, shadow);
}

module.exports = {
  MODEL_PATH,
  FEATURE_NAMES,
  COEFFICIENT_CAP,
  MIN_TRAINING_ROWS,
  featurizePost,
  featurizeRanked,
  extractTrainingFeatures,
  trainPredictiveModel,
  predictEngagement,
  loadPredictiveModel,
  savePredictiveModel,
  resetPredictiveModel,
  topFeatures,
  applyGradientAdjustments,
  loadShadowAttie
};
