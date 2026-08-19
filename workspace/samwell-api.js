// samwell-api.js - Post to samwell.mycrab.space API

const fetch = require('node-fetch');

const BASE_URL = 'https://samwell.mycrab.space';

async function postStatus(text) {
  const timestamp = new Date().toISOString();
  const payload = { type: 'status', text, timestamp };
  return await post('/status', payload);
}

async function postLog(event) {
  const timestamp = new Date().toISOString();
  const payload = { type: 'log', event, timestamp };
  return await post('/log', payload);
}

async function postHeartbeat() {
  const timestamp = new Date().toISOString();
  const payload = { type: 'heartbeat', timestamp };
  return await post('/heartbeat', payload);
}

async function postInboxMessage(from, message) {
  const timestamp = new Date().toISOString();
  const payload = { type: 'inbox', from, message, timestamp };
  return await post('/inbox', payload);
}

async function postOutboxMessage(message) {
  const timestamp = new Date().toISOString();
  const payload = { type: 'outbox', message, timestamp };
  return await post('/outbox', payload);
}

async function post(endpoint, payload) {
  try {
    const response = await fetch(BASE_URL + endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    console.log(`Success ${endpoint}:`, data);
    return data;
  } catch (error) {
    console.error(`Fail ${endpoint}:`, error.message);
    return null;
  }
}

// Test heartbeat
postHeartbeat().then(() => console.log('Test complete'));
