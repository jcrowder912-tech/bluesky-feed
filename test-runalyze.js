const https = require('https');
const fs = require('fs');

const config = JSON.parse(fs.readFileSync('runalyze.json', 'utf8'));
const API_KEY = config.api_key;

console.log('Testing new Premium Runalyze API key...');
console.log('Key starts with:', API_KEY.substring(0,8) + '...\\n');

const tests = [
  '/api/v1/ping',
  '/api/v1/metrics/sleep?limit=5',
  '/api/v1/statistics/current'
];

function testAPI(path) {
  return new Promise(resolve => {
    const req = https.request({
      hostname: 'runalyze.com',
      path: path,
      method: 'GET',
      headers: {
        'token': API_KEY,
        'Accept': 'application/json'
      }
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        resolve({path, status: res.statusCode, body: data});
      });
    });
    req.on('error', e => resolve({path, status: 'error', error: e.message}));
    req.end();
  });
}

async function run() {
  for (let path of tests) {
    console.log(`Testing ${path}...`);
    const r = await testAPI(path);
    console.log('Status:', r.status);
    if (r.status === 200) {
      console.log('✅ Success');
      if (path.includes('sleep')) {
        try {
          const json = JSON.parse(r.body);
          console.log('Sleep entries returned:', json.data ? json.data.length : 'unknown');
        } catch(e) {
          console.log('Could not parse JSON');
        }
      }
    } else if (r.status === 403) {
      console.log('⚠️ Auth works, but this endpoint is forbidden for current access level');
      console.log('Response:', r.body.substring(0, 350));
    } else if (r.status === 401) {
      console.log('❌ Unauthorized. Ensure Personal API token is active and sent as header: token');
      console.log('Response:', r.body.substring(0, 350));
    } else {
      console.log('Response:', r.body.substring(0, 350));
    }
    console.log('---');
  }
  console.log('\\nTest complete.');
}

run();
