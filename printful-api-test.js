const axios = require('axios');

const token = 'Y8J7KYZILg0GyNjXIpUio21J2f1pVBcvMpZ7vGLy';

async function testPrintful() {
  try {
    console.log('Testing Printful API with your token...\n');
    
    // Test store info
    let res = await axios.get('https://api.printful.com/store/profile', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    console.log('✅ Store Profile:', res.data.result?.name || 'No name returned');
    
    // Get synced products
    res = await axios.get('https://api.printful.com/sync/products', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    
    console.log(`\n✅ You currently have ${res.data.result.length} synced products:`);
    res.data.result.forEach(p => {
      console.log(`   • ${p.name} (${p.variants} variants)`);
    });
    
  } catch (err) {
    console.error('Error:', err.response?.data || err.message);
  }
}

testPrintful();