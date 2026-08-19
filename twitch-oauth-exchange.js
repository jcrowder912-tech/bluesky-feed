const https = require('https');
const fs = require('fs');
const path = require('path');
const querystring = require('querystring');

function loadCredentials() {
  const filePath = path.join(__dirname, 'credentials', 'twitch.json');
  const fileCreds = fs.existsSync(filePath)
    ? JSON.parse(fs.readFileSync(filePath, 'utf8'))
    : {};

  const creds = {
    client_id: process.env.TWITCH_CLIENT_ID || fileCreds.client_id,
    client_secret: process.env.TWITCH_CLIENT_SECRET || fileCreds.client_secret,
    code: process.env.TWITCH_OAUTH_CODE || fileCreds.code,
    redirect_uri:
      process.env.TWITCH_REDIRECT_URI ||
      fileCreds.redirect_uri ||
      'http://127.0.0.1:18791/twitch/callback'
  };

  const missing = Object.entries(creds)
    .filter(([, value]) => !value)
    .map(([key]) => key);

  if (missing.length) {
    throw new Error(
      `Missing required Twitch credentials: ${missing.join(', ')}. ` +
        'Set env vars or create credentials/twitch.json from credentials/twitch.template.json.'
    );
  }

  return creds;
}

const creds = loadCredentials();

const data = querystring.stringify({
  client_id: creds.client_id,
  client_secret: creds.client_secret,
  code: creds.code,
  grant_type: 'authorization_code',
  redirect_uri: creds.redirect_uri
});

const options = {
  hostname: 'id.twitch.tv',
  path: '/oauth2/token',
  method: 'POST',
  headers: {
    'Content-Type': 'application/x-www-form-urlencoded',
    'Content-Length': Buffer.byteLength(data)
  }
};

const req = https.request(options, (res) => {
  let response = '';
  res.on('data', (chunk) => { response += chunk; });
  res.on('end', () => {
    console.log('Status:', res.statusCode);
    console.log('Response:', response);
    if (res.statusCode === 200) {
      console.log('\n✅ Token exchange successful!');
      try {
        const tokens = JSON.parse(response);
        console.log('Access Token received');
        console.log('Refresh Token received');
      } catch (e) {}
    } else {
      console.log('\n❌ Token exchange failed');
    }
  });
});

req.on('error', (e) => console.error('Request error:', e.message));
req.write(data);
req.end();
console.log('Exchanging authorization code for tokens...');
