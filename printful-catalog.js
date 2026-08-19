const https = require('https');
const token = 'Y8J7KYZILg0GyNjXIpUio21J2f1pVBcvMpZ7vGLy';

function apiCall(path, callback) {
  const options = {
    hostname: 'api.printful.com',
    path: path,
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json'
    }
  };

  https.get(options, (res) => {
    let data = '';
    res.on('data', chunk => { data += chunk; });
    res.on('end', () => {
      try {
        const json = JSON.parse(data);
        callback(json);
      } catch (e) {
        console.error('JSON parse error on ' + path);
        console.log(data);
      }
    });
  }).on('error', (e) => {
    console.error('Request error:', e.message);
  });
}

// 1. Get full list of synced products
apiCall('/sync/products', (res) => {
  console.log('=== PRINTFUL CATALOG PULLED SUCCESSFULLY ===\n');
  console.log(`You have ${res.result.length} synced products in Velvet Claw:\n`);

  res.result.forEach((product, index) => {
    console.log(`${index+1}. ${product.name}`);
    console.log(`   → ${product.variants} variants | Synced: ${product.synced}`);
    console.log(`   → ID: ${product.id}`);
    if (product.thumbnail_url) console.log(`   → Has thumbnail`);
    console.log('');
  });

  console.log('Next steps:');
  console.log('• Analyzing your 5 design PNGs in Copilot-Shared\\TShirt-Designs');
  console.log('• Creating optimized titles, descriptions, and tags for both Printful and TikTok Shop');
  console.log('• Preparing upload/sync plan for any missing or improved products');
  console.log('\nI will now inspect the actual image files...');
});