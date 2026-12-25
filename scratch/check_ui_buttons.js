const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

console.log('====================================================');
console.log('🔍 AUDITING FRONTEND INTERACTIVE ELEMENTS & IDS');
console.log('====================================================');

const idRegex = /id=["']([a-zA-Z0-9_-]+)["']/g;
let match;
const ids = new Set();
while ((match = idRegex.exec(html)) !== null) {
  ids.add(match[1]);
}

console.log(`Found ${ids.size} unique IDs in index.html.`);

// Check which IDs are referenced in app.js
const unreferenced = [];
const referenced = [];
for (const id of ids) {
  if (js.includes(`'${id}'`) || js.includes(`"${id}"`) || js.includes(`\`${id}\``) || js.includes(`#${id}`)) {
    referenced.push(id);
  } else {
    unreferenced.push(id);
  }
}

console.log(`Referenced in app.js: ${referenced.length}`);
console.log(`Unreferenced in app.js: ${unreferenced.length}`);
if (unreferenced.length > 0) {
  console.log('Unreferenced IDs (may be CSS-only or dead):', unreferenced);
}

// Check for broken querySelectors or getElementById in app.js
const domQueryRegex = /(?:getElementById|querySelector)\(\s*['"]#?([a-zA-Z0-9_-]+)['"]\s*\)/g;
const jsQueriedIds = new Set();
while ((match = domQueryRegex.exec(js)) !== null) {
  jsQueriedIds.add(match[1]);
}

console.log(`\nQueried IDs in app.js: ${jsQueriedIds.size}`);
const missingInHtml = [];
for (const qId of jsQueriedIds) {
  if (!ids.has(qId)) {
    // Some IDs might be dynamically generated (e.g. modal overlays, dynamic rows)
    missingInHtml.push(qId);
  }
}

console.log(`Queried in app.js but not static in index.html: ${missingInHtml.length}`);
if (missingInHtml.length > 0) {
  console.log('IDs queried but not in static index.html (checking dynamic vs missing):', missingInHtml);
}
