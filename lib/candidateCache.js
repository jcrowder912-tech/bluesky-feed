'use strict';

const CACHE_TTL_MS = 60 * 1000;
const cache = new Map();

function getCacheKey(prefix, key) {
  return `${prefix}:${typeof key === 'string' ? key : JSON.stringify(key)}`;
}

function getCached(prefix, key) {
  const fullKey = getCacheKey(prefix, key);
  const entry = cache.get(fullKey);
  if (!entry) return null;
  if (Date.now() > entry.expires) {
    cache.delete(fullKey);
    return null;
  }
  return entry.value;
}

function setCached(prefix, key, value) {
  const fullKey = getCacheKey(prefix, key);
  cache.set(fullKey, {
    value: value,
    expires: Date.now() + CACHE_TTL_MS
  });
}

function clearCache() {
  cache.clear();
}

module.exports = {
  getCached,
  setCached,
  clearCache,
  CACHE_TTL_MS
};
