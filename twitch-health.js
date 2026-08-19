const https = require('https');
const fs = require('fs');
const path = require('path');

function loadCredentials() {
  // Priority: env vars → credentials/twitch.json → template (for guidance only)
  const filePath = path.join(__dirname, 'credentials', 'twitch.json');
  let fileCreds = {};
  if (fs.existsSync(filePath)) {
    try {
      fileCreds = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (e) {
      console.warn('Warning: Could not parse credentials/twitch.json');
    }
  }

  const creds = {
    client_id: process.env.TWITCH_CLIENT_ID || fileCreds.client_id,
    client_secret: process.env.TWITCH_CLIENT_SECRET || fileCreds.client_secret,
  };

  const missing = Object.entries(creds)
    .filter(([, value]) => !value)
    .map(([key]) => key.toUpperCase());

  if (missing.length) {
    console.error(`\n❌ Missing Twitch credentials: ${missing.join(', ')}`);
    console.error('Create credentials/twitch.json from twitch.template.json or set environment variables.');
    process.exit(1);
  }

  return creds;
}

const creds = loadCredentials();

function post(url, postData, callback) {
  const data = new URLSearchParams(postData);
  const options = {
    hostname: 'id.twitch.tv',
    path: url,
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(data.toString())
    }
  };

  const req = https.request(options, (res) => {
    let response = '';
    res.on('data', chunk => response += chunk);
    res.on('end', () => {
      console.log(`Status: ${res.statusCode}`);
      try {
        const json = JSON.parse(response);
        console.log(JSON.stringify(json, null, 2));
        callback && callback(true, json);
      } catch (e) {
        console.log(response);
        callback && callback(false, response);
      }
    });
  });

  req.on('error', e => {
    console.error('Request error:', e.message);
    callback && callback(false);
  });
  req.write(data.toString());
  req.end();
}

console.log('🔄 Requesting fresh Twitch app access token...');
post('/oauth2/token', {
  client_id: creds.client_id,
  client_secret: creds.client_secret,
  grant_type: 'client_credentials'
}, (success, data) => {
  if (!success || !data.access_token) {
    console.log('❌ Failed to obtain token');
    return;
  }

  console.log('\n✅ App access token obtained successfully');

  const validateOptions = {
    hostname: 'id.twitch.tv',
    path: '/oauth2/validate',
    method: 'GET',
    headers: {
      'Authorization': `OAuth ${data.access_token}`
    }
  };

  https.get(validateOptions, (res) => {
    let body = '';
    res.on('data', chunk => body += chunk);
    res.on('end', () => {
      console.log('\n🔐 Token Validation Result:');
      try {
        const json = JSON.parse(body);
        console.log(JSON.stringify(json, null, 2));
        console.log('\n🎉 Twitch health check: PASSED');
        console.log(`Client ID : ${json.client_id}`);
        console.log(`Expires in: ${Math.round(json.expires_in / 86400)} days`);
      } catch (e) {
        console.log('Raw response:', body);
      }
    });
  });
});
