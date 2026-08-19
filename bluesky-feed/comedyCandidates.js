'use strict';

const { fetchThemedCandidates } = require('./themedCandidates.js');

const COMEDY_TERMS = ['comedy', 'standup comedy', 'joke'];
const COMEDY_ACCOUNTS = [];

async function fetchComedyCandidates(agent, options = {}) {
  return fetchThemedCandidates(agent, {
    ...options,
    label: 'comedy',
    terms: options.terms || COMEDY_TERMS,
    accounts: options.accounts || COMEDY_ACCOUNTS
  });
}

module.exports = { fetchComedyCandidates, COMEDY_TERMS };
