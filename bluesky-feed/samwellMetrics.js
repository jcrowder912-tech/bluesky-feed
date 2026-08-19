'use strict';

// Append-only metrics store for feed performance. One JSON object per line so writes are atomic
// enough for concurrent requests and the history stays greppable.

const fs = require('node:fs');
const path = require('node:path');

const METRICS_PATH = process.env.SAMWELL_METRICS_PATH ||
  path.join(__dirname, 'logs', 'feed-metrics.jsonl');

// Relative importance of each engagement signal when collapsing to a single 0-100 score.
const PERFORMANCE_WEIGHTS = {
  ctr: 0.30,
  likeRate: 0.25,
  repostRate: 0.20,
  replyRate: 0.15,
  dwell: 0.10
};

const DWELL_SATURATION_MS = 30000;

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function safeRate(numerator, denominator) {
  const d = num(denominator);
  if (!d) return 0;
  return Math.min(1, num(numerator) / d);
}

function recordFeedMetrics(feedId, metrics = {}, context = {}) {
  const entry = {
    feedId: String(feedId || 'unknown'),
    recordedAt: new Date().toISOString(),
    metrics: {
      impressions: num(metrics.impressions),
      clicks: num(metrics.clicks),
      likes: num(metrics.likes),
      reposts: num(metrics.reposts),
      replies: num(metrics.replies),
      dwellMs: num(metrics.dwellMs)
    },
    profile: context.profile || null,
    sourcesUsed: Array.isArray(context.sourcesUsed) ? context.sourcesUsed : [],
    influence: context.influence || null,
    sharedTrending: Array.isArray(context.sharedTrending) ? context.sharedTrending.slice(0, 20) : null,
    sharedInfluencers: Array.isArray(context.sharedInfluencers) ? context.sharedInfluencers.slice(0, 20) : null,
    // Compact per-post feature snapshot; the predictor trains on these rows.
    postFeatures: Array.isArray(context.postFeatures)
      ? context.postFeatures.slice(0, 25).map((row) => row.map((v) => Number(Number(v).toFixed(4))))
      : null,
    predictedEngagement: Number.isFinite(context.predictedEngagement)
      ? Number(context.predictedEngagement.toFixed(4))
      : null,
    synthetic: context.synthetic !== false
  };

  entry.performanceScore = computePerformanceScore(entry.metrics);

  try {
    ensureDir(METRICS_PATH);
    fs.appendFileSync(METRICS_PATH, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch (err) {
    console.warn(`Metrics write failed: ${err?.message || err}`);
  }

  return entry;
}

function readAllEntries() {
  if (!fs.existsSync(METRICS_PATH)) return [];
  try {
    return fs.readFileSync(METRICS_PATH, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch (err) {
    console.warn(`Metrics read failed: ${err?.message || err}`);
    return [];
  }
}

function emptyTotals() {
  return { impressions: 0, clicks: 0, likes: 0, reposts: 0, replies: 0, dwellMs: 0, samples: 0 };
}

function addTotals(target, metrics) {
  target.impressions += num(metrics.impressions);
  target.clicks += num(metrics.clicks);
  target.likes += num(metrics.likes);
  target.reposts += num(metrics.reposts);
  target.replies += num(metrics.replies);
  target.dwellMs += num(metrics.dwellMs);
  target.samples += 1;
  return target;
}

function getHistoricalMetrics(feedId, options = {}) {
  const entries = readAllEntries().filter((e) => !feedId || e.feedId === feedId);
  const limited = options.limit ? entries.slice(-Number(options.limit)) : entries;

  const totals = emptyTotals();
  const byProfile = {};
  const bySource = {};
  const influence = { clusterMatches: 0, trendingHits: 0, influencerHits: 0 };
  let lastRecordedAt = null;
  let predictedSum = 0;
  let predictedCount = 0;

  for (const entry of limited) {
    addTotals(totals, entry.metrics);
    lastRecordedAt = entry.recordedAt || lastRecordedAt;

    const profileKey = entry.profile || 'default';
    byProfile[profileKey] = addTotals(byProfile[profileKey] || emptyTotals(), entry.metrics);

    for (const source of entry.sourcesUsed || []) {
      const bucket = bySource[source] || { ...emptyTotals(), lastSeenAt: null };
      addTotals(bucket, entry.metrics);
      bucket.lastSeenAt = entry.recordedAt || bucket.lastSeenAt;
      bySource[source] = bucket;
    }

    if (entry.influence) {
      influence.clusterMatches += num(entry.influence.clusterMatches);
      influence.trendingHits += num(entry.influence.trendingHits);
      influence.influencerHits += num(entry.influence.influencerHits);
    }

    if (Number.isFinite(entry.predictedEngagement)) {
      predictedSum += entry.predictedEngagement;
      predictedCount += 1;
    }
  }

  const performanceScore = computePerformanceScore(totals);

  return {
    feedId: feedId || null,
    sampleCount: limited.length,
    totals,
    byProfile,
    bySource,
    influence,
    lastRecordedAt,
    entries: limited,
    averagePredictedEngagement: predictedCount ? Number((predictedSum / predictedCount).toFixed(4)) : null,
    actualEngagement: Number((performanceScore / 100).toFixed(4)),
    performanceScore
  };
}

function computePerformanceScore(metrics = {}) {
  const impressions = num(metrics.impressions);
  if (!impressions) return 0;

  const rates = {
    ctr: safeRate(metrics.clicks, impressions),
    likeRate: safeRate(metrics.likes, impressions),
    repostRate: safeRate(metrics.reposts, impressions),
    replyRate: safeRate(metrics.replies, impressions),
    dwell: Math.min(1, num(metrics.dwellMs) / (impressions * DWELL_SATURATION_MS))
  };

  const score = Object.entries(PERFORMANCE_WEIGHTS)
    .reduce((total, [key, weight]) => total + (rates[key] * weight), 0);

  return Math.max(0, Math.min(100, Math.round(score * 100)));
}

const SNAPSHOT_PATH = process.env.SAMWELL_SNAPSHOT_PATH ||
  path.join(path.dirname(METRICS_PATH), 'cross-feed-snapshots.jsonl');

function recordCrossFeedSnapshot(profile = {}, context = {}) {
  const snapshot = {
    recordedAt: new Date().toISOString(),
    globalAverage: num(profile.globalAverage),
    feedIds: profile.feedIds || [],
    perFeed: Object.fromEntries(
      Object.entries(profile.perFeed || {}).map(([id, data]) => [id, {
        performanceScore: num(data.performanceScore),
        deltaVsGlobal: num(data.deltaVsGlobal),
        samples: num(data.samples)
      }])
    ),
    correlations: (profile.correlations || []).slice(0, 20),
    sharedClusters: (profile.sharedClusters || []).slice(0, 10),
    sharedTrending: (profile.sharedTrending || []).slice(0, 10),
    sharedInfluencers: (profile.sharedInfluencers || []).slice(0, 10),
    note: context.note || null
  };

  try {
    ensureDir(SNAPSHOT_PATH);
    fs.appendFileSync(SNAPSHOT_PATH, `${JSON.stringify(snapshot)}\n`, 'utf8');
  } catch (err) {
    console.warn(`Cross-feed snapshot write failed: ${err?.message || err}`);
  }

  return snapshot;
}

function getCrossFeedSnapshots(limit = 20) {
  if (!fs.existsSync(SNAPSHOT_PATH)) return [];
  try {
    const rows = fs.readFileSync(SNAPSHOT_PATH, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    return limit ? rows.slice(-limit) : rows;
  } catch {
    return [];
  }
}

function clearCrossFeedSnapshots() {
  let removed = 0;
  try {
    if (fs.existsSync(SNAPSHOT_PATH)) {
      removed = getCrossFeedSnapshots(0).length;
      fs.unlinkSync(SNAPSHOT_PATH);
    }
  } catch (err) {
    console.warn(`Cross-feed snapshot reset failed: ${err?.message || err}`);
  }
  return { removed, path: SNAPSHOT_PATH };
}

const COOPERATIVE_PATH = process.env.SAMWELL_COOPERATIVE_PATH ||
  path.join(path.dirname(METRICS_PATH), 'cooperative-snapshots.jsonl');

function recordCooperativeSnapshot(feedId, profile = {}, context = {}) {
  const snapshot = {
    feedId: String(feedId || 'unknown'),
    recordedAt: new Date().toISOString(),
    consensus: num(profile.consensus),
    agreementZones: (profile.agreementZones || []).slice(0, 20),
    divergenceZones: (profile.divergenceZones || []).slice(0, 20),
    reinforcement: profile.reinforcement || {},
    correction: profile.correction || {},
    predictiveMultiplier: num(profile.predictiveMultiplier) || 1,
    deltas: context.deltas || null,
    note: context.note || null
  };

  try {
    ensureDir(COOPERATIVE_PATH);
    fs.appendFileSync(COOPERATIVE_PATH, `${JSON.stringify(snapshot)}\n`, 'utf8');
  } catch (err) {
    console.warn(`Cooperative snapshot write failed: ${err?.message || err}`);
  }

  return snapshot;
}

function getCooperativeSnapshots(limit = 20, feedId = null) {
  if (!fs.existsSync(COOPERATIVE_PATH)) return [];
  try {
    const rows = fs.readFileSync(COOPERATIVE_PATH, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .filter((row) => !feedId || row.feedId === feedId);
    return limit ? rows.slice(-limit) : rows;
  } catch {
    return [];
  }
}

function clearCooperativeSnapshots() {
  let removed = 0;
  try {
    if (fs.existsSync(COOPERATIVE_PATH)) {
      removed = getCooperativeSnapshots(0).length;
      fs.unlinkSync(COOPERATIVE_PATH);
    }
  } catch (err) {
    console.warn(`Cooperative snapshot reset failed: ${err?.message || err}`);
  }
  return { removed, path: COOPERATIVE_PATH };
}

const COTRAINING_PATH = process.env.SAMWELL_COTRAINING_PATH ||
  path.join(path.dirname(METRICS_PATH), 'cotraining-snapshots.jsonl');

function recordCoTrainingSnapshot(feedId, payload = {}) {
  const snapshot = {
    feedId: String(feedId || 'unknown'),
    recordedAt: new Date().toISOString(),
    latentFactors: payload.latentFactors || {},
    coherence: num(payload.coherence),
    gradients: payload.gradients || {},
    predictiveDeltas: payload.predictiveDeltas || {},
    shadowDeltas: payload.shadowDeltas || {},
    shadowVersion: num(payload.shadowVersion),
    note: payload.note || null
  };

  try {
    ensureDir(COTRAINING_PATH);
    fs.appendFileSync(COTRAINING_PATH, `${JSON.stringify(snapshot)}\n`, 'utf8');
  } catch (err) {
    console.warn(`Co-training snapshot write failed: ${err?.message || err}`);
  }

  return snapshot;
}

function getCoTrainingSnapshots(limit = 20, feedId = null) {
  if (!fs.existsSync(COTRAINING_PATH)) return [];
  try {
    const rows = fs.readFileSync(COTRAINING_PATH, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .filter((row) => !feedId || row.feedId === feedId);
    return limit ? rows.slice(-limit) : rows;
  } catch {
    return [];
  }
}

function clearCoTrainingSnapshots() {
  let removed = 0;
  try {
    if (fs.existsSync(COTRAINING_PATH)) {
      removed = getCoTrainingSnapshots(0).length;
      fs.unlinkSync(COTRAINING_PATH);
    }
  } catch (err) {
    console.warn(`Co-training snapshot reset failed: ${err?.message || err}`);
  }
  return { removed, path: COTRAINING_PATH };
}

const TEMPORAL_PATH = process.env.SAMWELL_TEMPORAL_PATH ||
  path.join(path.dirname(METRICS_PATH), 'temporal-memory.jsonl');

// ISO-8601 week key, e.g. 2026-W33. Weeks are the atomic bucket for long-term memory.
function isoWeekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function recordTemporalSnapshot(feedId, payload = {}) {
  const now = payload.at ? new Date(payload.at) : new Date();
  const snapshot = {
    feedId: String(feedId || 'unknown'),
    recordedAt: now.toISOString(),
    week: isoWeekKey(now),
    month: now.getMonth() + 1,
    dayOfWeek: now.getDay(),
    isWeekend: now.getDay() === 0 || now.getDay() === 6,
    weights: payload.weights || {},
    shadowStrengths: payload.shadowStrengths || {},
    coherence: num(payload.coherence),
    latentFactors: payload.latentFactors || {},
    coefficientSummary: payload.coefficientSummary || {},
    performanceScore: num(payload.performanceScore),
    sourcesUsed: Array.isArray(payload.sourcesUsed) ? payload.sourcesUsed : []
  };

  try {
    ensureDir(TEMPORAL_PATH);
    fs.appendFileSync(TEMPORAL_PATH, `${JSON.stringify(snapshot)}\n`, 'utf8');
  } catch (err) {
    console.warn(`Temporal snapshot write failed: ${err?.message || err}`);
  }

  return snapshot;
}

function getTemporalMemory(feedId = null, limit = 0) {
  if (!fs.existsSync(TEMPORAL_PATH)) return [];
  try {
    const rows = fs.readFileSync(TEMPORAL_PATH, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .filter((row) => !feedId || row.feedId === feedId);
    return limit ? rows.slice(-limit) : rows;
  } catch {
    return [];
  }
}

function clearTemporalMemory(feedId = null) {
  const rows = getTemporalMemory();
  const remaining = feedId ? rows.filter((r) => r.feedId !== feedId) : [];
  const removed = rows.length - remaining.length;

  try {
    ensureDir(TEMPORAL_PATH);
    if (!remaining.length) {
      if (fs.existsSync(TEMPORAL_PATH)) fs.unlinkSync(TEMPORAL_PATH);
    } else {
      fs.writeFileSync(TEMPORAL_PATH, `${remaining.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
    }
  } catch (err) {
    console.warn(`Temporal memory reset failed: ${err?.message || err}`);
    return { removed: 0, remaining: rows.length, path: TEMPORAL_PATH };
  }

  return { removed, remaining: remaining.length, path: TEMPORAL_PATH };
}

const META_PATH = process.env.SAMWELL_META_PATH ||
  path.join(path.dirname(METRICS_PATH), 'meta-learning.jsonl');

function recordMetaSnapshot(feedId, payload = {}) {
  const snapshot = {
    feedId: String(feedId || 'unknown'),
    recordedAt: new Date().toISOString(),
    fast: payload.fast || {},
    slow: payload.slow || {},
    cooperative: payload.cooperative || {},
    coTraining: payload.coTraining || {},
    crossFeedCoherence: num(payload.crossFeedCoherence),
    note: payload.note || null
  };

  try {
    ensureDir(META_PATH);
    fs.appendFileSync(META_PATH, `${JSON.stringify(snapshot)}\n`, 'utf8');
  } catch (err) {
    console.warn(`Meta snapshot write failed: ${err?.message || err}`);
  }

  return snapshot;
}

function getMetaMemory(feedId = null, limit = 0) {
  if (!fs.existsSync(META_PATH)) return [];
  try {
    const rows = fs.readFileSync(META_PATH, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .filter((row) => !feedId || row.feedId === feedId);
    return limit ? rows.slice(-limit) : rows;
  } catch {
    return [];
  }
}

function clearMetaMemory(feedId = null) {
  const rows = getMetaMemory();
  const remaining = feedId ? rows.filter((r) => r.feedId !== feedId) : [];
  const removed = rows.length - remaining.length;

  try {
    ensureDir(META_PATH);
    if (!remaining.length) {
      if (fs.existsSync(META_PATH)) fs.unlinkSync(META_PATH);
    } else {
      fs.writeFileSync(META_PATH, `${remaining.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
    }
  } catch (err) {
    console.warn(`Meta memory reset failed: ${err?.message || err}`);
    return { removed: 0, remaining: rows.length, path: META_PATH };
  }

  return { removed, remaining: remaining.length, path: META_PATH };
}

function clearFeedMetrics(feedId) {
  const entries = readAllEntries();
  const remaining = feedId ? entries.filter((e) => e.feedId !== feedId) : [];
  const removed = entries.length - remaining.length;

  try {
    ensureDir(METRICS_PATH);
    fs.writeFileSync(METRICS_PATH, remaining.map((e) => JSON.stringify(e)).join('\n') + (remaining.length ? '\n' : ''), 'utf8');
  } catch (err) {
    console.warn(`Metrics reset failed: ${err?.message || err}`);
    return { removed: 0, remaining: entries.length };
  }

  return { removed, remaining: remaining.length };
}

module.exports = {
  METRICS_PATH,
  SNAPSHOT_PATH,
  COOPERATIVE_PATH,
  PERFORMANCE_WEIGHTS,
  recordFeedMetrics,
  getHistoricalMetrics,
  computePerformanceScore,
  clearFeedMetrics,
  recordCrossFeedSnapshot,
  getCrossFeedSnapshots,
  clearCrossFeedSnapshots,
  recordCooperativeSnapshot,
  getCooperativeSnapshots,
  clearCooperativeSnapshots,
  COTRAINING_PATH,
  recordCoTrainingSnapshot,
  getCoTrainingSnapshots,
  clearCoTrainingSnapshots,
  TEMPORAL_PATH,
  isoWeekKey,
  recordTemporalSnapshot,
  getTemporalMemory,
  clearTemporalMemory,
  META_PATH,
  recordMetaSnapshot,
  getMetaMemory,
  clearMetaMemory
};
