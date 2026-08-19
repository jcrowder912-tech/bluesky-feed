'use strict';

const { fetchThemedCandidates } = require('./themedCandidates.js');

const VELVET_TERMS = ['velvet claw', 'velvetclaw'];
const VELVET_ACCOUNTS = ['samwellclaw.bsky.social'];

async function fetchVelvetCandidates(agent, options = {}) {
  return fetchThemedCandidates(agent, {
    ...options,
    label: 'velvet',
    terms: options.terms || VELVET_TERMS,
    accounts: options.accounts || VELVET_ACCOUNTS
  });
}

module.exports = { fetchVelvetCandidates, VELVET_TERMS };
