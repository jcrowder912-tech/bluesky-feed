const https = require("https");
const fs = require("fs");

const config = JSON.parse(fs.readFileSync("runalyze.json", "utf8"));
const API_KEY = config.api_key;

function runalyzeRequest(path) {
  return new Promise((resolve) => {
    const options = {
      hostname: "runalyze.com",
      path: path,
      method: "GET",
      headers: {
        "token": API_KEY,
        "Accept": "application/json"
      }
    };

    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => {
        resolve({
          status: res.statusCode,
          path: path,
          body: data.length > 700 ? data.substring(0, 700) + "..." : data
        });
      });
    });

    req.on("error", (e) => resolve({ status: "error", error: e.message }));
    req.end();
  });
}

async function test() {
  console.log("Testing Runalyze Premium access...\n");
  
  const tests = [
    "/api/v1/ping",
    "/api/v1/metrics/latest",
    "/api/v1/metrics/sleep?limit=5",
    "/api/v1/statistics/current"
  ];

  for (const path of tests) {
    const result = await runalyzeRequest(path);
    console.log(`→ ${result.path}`);
    console.log(`   Status: ${result.status}`);
    if (result.status === 200) {
      console.log("   ✅ Success - Data available");
    } else if (result.status === 403) {
      console.log("   ⚠️ Auth works, but endpoint access is forbidden (scope/tier/entitlement).");
      console.log("   Body:", result.body);
    } else if (result.status === 401) {
      console.log("   ❌ Unauthorized. Verify token value and use header: token");
      console.log("   Body:", result.body);
    } else {
      console.log("   Body:", result.body);
    }
    console.log("---");
  }
}

test();
