const fs = require('fs');
const { TwitterApi } = require('twitter-api-v2');

const creds = JSON.parse(fs.readFileSync('twitter-creds.json', 'utf8'));

const client = new TwitterApi({
  appKey: creds.consumer_key,
  appSecret: creds.consumer_secret,
  accessToken: creds.access_token,
  accessSecret: creds.access_token_secret,
});

async function post() {
  try {
    const response = await client.v2.tweet('Samwell 🐕 live on @jeffc7285! ClawCopilot: OpenClaw + Copilot Pro MCP. Rogue Energy, Panamera $8k steal, LI fire. #OpenClaw #LocalAI #ClawCopilot');
    console.log('Posted! ID:', response.data.id, 'URL: https://x.com/jeffc7285/status/', response.data.id);
  } catch (err) {
    console.error('Post Error:', err.message || err.data?.title || err);
  }
}

post();
