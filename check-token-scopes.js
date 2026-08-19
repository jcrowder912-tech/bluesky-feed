const https = require('https');

const token = "oauth:mg3q7sf1yv1zqdmx44ceoybwjt5a0x"; // from your twitch.json

const options = {
  hostname: 'id.twitch.tv',
  path: '/oauth2/validate',
  method: 'GET',
  headers: {
    'Authorization': `OAuth ${token.replace('oauth:', '')}`
  }
};

console.log('Checking scopes of current chat token...\n');

https.get(options, (res) => {
  let data = '';
  res.on('data', chunk => data += chunk);
  res.on('end', () => {
    console.log('Status:', res.statusCode);
    console.log('Response:');
    console.log(data);
  });
}).on('error', (err) => {
  console.error('Error:', err.message);
});
