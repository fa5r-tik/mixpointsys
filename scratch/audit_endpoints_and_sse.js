const fs = require('fs');
const path = require('path');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const serverJs = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

console.log('====================================================');
console.log('🔍 DETAILED API ROUTE & FETCH CROSS-VERIFICATION');
console.log('====================================================');

// Extract server routes
const serverRoutes = [];
const routeRegex = /app\.(get|post|put|delete|patch)\(\s*(\[[^\]]+\]|'[^']+'|"[^"]+")/g;
let match;
while ((match = routeRegex.exec(serverJs)) !== null) {
  const method = match[1].toUpperCase();
  let r = match[2];
  if (r.startsWith('[')) {
    // Array of routes
    const parts = r.slice(1, -1).split(',').map(s => s.trim().replace(/['"]/g, ''));
    parts.forEach(p => serverRoutes.push({ method, route: p }));
  } else {
    serverRoutes.push({ method, route: r.replace(/['"]/g, '') });
  }
}

console.log(`Total server endpoints registered: ${serverRoutes.length}`);

// Extract all fetch calls in app.js
// Match fetch('url', ...) or fetch(`/api/...`, ...)
const fetchLines = [];
const appLines = appJs.split('\n');
appLines.forEach((line, idx) => {
  const fMatch = line.match(/fetch\(\s*(`[^`]+`|'[^']+'|"[^"]+")(?:\s*,\s*(\{[\s\S]*?\}))?/);
  if (fMatch) {
    const rawUrl = fMatch[1];
    // Guess method
    let method = 'GET';
    if (line.includes("method: 'POST'") || line.includes('method: "POST"') || line.includes("method: 'post'")) method = 'POST';
    else if (line.includes("method: 'PUT'") || line.includes('method: "PUT"')) method = 'PUT';
    else if (line.includes("method: 'DELETE'") || line.includes('method: "DELETE"')) method = 'DELETE';
    else {
      // Look forward a few lines for method
      for (let k = idx + 1; k < Math.min(idx + 10, appLines.length); k++) {
        if (appLines[k].includes("method: 'POST'") || appLines[k].includes('method: "POST"')) { method = 'POST'; break; }
        if (appLines[k].includes("method: 'PUT'") || appLines[k].includes('method: "PUT"')) { method = 'PUT'; break; }
        if (appLines[k].includes("method: 'DELETE'") || appLines[k].includes('method: "DELETE"')) { method = 'DELETE'; break; }
        if (appLines[k].includes('});') || appLines[k].includes('fetch(')) break;
      }
    }
    fetchLines.push({ lineNum: idx + 1, rawUrl, method });
  }
});

console.log(`Total fetch calls extracted from app.js: ${fetchLines.length}`);

// Check each fetch URL against server routes
function routeToPattern(route) {
  // Replace :param with [^/]+
  const escaped = route.replace(/:[a-zA-Z0-9_]+/g, '[^/]+');
  return new RegExp('^' + escaped + '(\\?.*)?$');
}

let mismatches = 0;
fetchLines.forEach(f => {
  // Normalize template literals: replace ${...} with dummy value
  let normalized = f.rawUrl.slice(1, -1).replace(/\$\{[^}]+\}/g, 'PARAM_VAL');
  if (normalized.startsWith('http://localhost:4000') || normalized.startsWith('http://localhost:3000')) {
    // External or explicit origin
    if (normalized.startsWith('http://localhost:4000')) {
      // WhatsApp service endpoint
      console.log(`[Line ${f.lineNum}] ${f.method} ${normalized} -> WhatsApp Service (Port 4000)`);
      return;
    }
    normalized = normalized.replace('http://localhost:3000', '');
  }

  // Remove query params
  const cleanUrl = normalized.split('?')[0];

  const matched = serverRoutes.some(sr => {
    const pattern = routeToPattern(sr.route);
    return pattern.test(cleanUrl) && (sr.method === f.method || f.method === 'UNKNOWN');
  });

  if (!matched) {
    // Check if matched with different method
    const anyMethod = serverRoutes.filter(sr => routeToPattern(sr.route).test(cleanUrl));
    if (anyMethod.length > 0) {
      console.log(`⚠️ [Line ${f.lineNum}] Method mismatch: fetch uses ${f.method} on '${cleanUrl}', but server has: ${anyMethod.map(m => m.method + ' ' + m.route).join(', ')}`);
    } else {
      console.log(`❌ [Line ${f.lineNum}] UNMATCHED ENDPOINT: ${f.method} '${cleanUrl}'`);
      mismatches++;
    }
  } else {
    // Matched
    // console.log(`✅ [Line ${f.lineNum}] ${f.method} ${cleanUrl}`);
  }
});

console.log(`\nVerification complete. Unmatched endpoints: ${mismatches}`);
