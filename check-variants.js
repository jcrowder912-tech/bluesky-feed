const https = require('https');
const token = 'Y8J7KYZILg0GyNjXIpUio21J2f1pVBcvMpZ7vGLy';

function get(path) {
  return new Promise((resolve, reject) => {
    https.get({
      hostname: 'api.printful.com',
      path: path,
      headers: {
        'Authorization': `Bearer ${token}`
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

async function check() {
  try {
    const res = await get('/sync/products');
    console.log("=== CURRENT VARIANT COUNTS IN PRINTFUL ===\n");
    res.result.forEach(p => {
      console.log(`${p.name}`);
      console.log(`   Variants: ${p.variants}`);
      console.log(`   Status: ${p.synced ? "Synced" : "Not synced"}`);
      console.log("   -----------------------------------");
    });
    console.log("\nNote: These numbers reflect what is currently published in Printful.");
  } catch (err) {
    console.error("Error:", err.message);
  }
}

check();