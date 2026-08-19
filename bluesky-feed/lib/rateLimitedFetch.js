'use strict';

// Centralized helper to reduce burst load on Bluesky.
// - Caches results for 60 seconds
// - Limits concurrent requests
// - Adds small delay between calls
// - Backs off on 429

const { getCached, setCached } = require('./candidateCache.js');

const CONCURRENT_LIMIT = 2;
const DELAY_MS = 350;
let activeRequests = 0;
let lastCallTime = 0;

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function rateLimitedFetch(keyPrefix, fetchFn, options = {}) {
  const cacheKey = `${keyPrefix}:${JSON.stringify(options)}`;
  
  const cached = getCached('fetch', cacheKey);
  if (cached) {
    return cached;
  }

  // Simple concurrency + rate limiting
  while (activeRequests >= CONCURRENT_LIMIT) {
    await sleep(100);
  }

  const now = Date.now();
  const timeSinceLast = now - lastCallTime;
  if (timeSinceLast < DELAY_MS) {
    await sleep(DELAY_MS - timeSinceLast);
  }

  activeRequests++;
  lastCallTime = Date.now();

  try {
    const result = await fetchFn();
    setCached('fetch', cacheKey, result);
    return result;
  } catch (err) {
    if (err?.status === 429) {
      console.warn(`[RateLimit] Backing off after 429 on ${keyPrefix}`);
      await sleep(2000); // longer backoff on 429
    }
    throw err;
  } finally {
    activeRequests--;
  }
}

module.exports = { rateLimitedFetch };
