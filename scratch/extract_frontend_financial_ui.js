const fs = require('fs');

const html = fs.readFileSync('public/index.html', 'utf8');
const appJs = fs.readFileSync('public/app.js', 'utf8');

// Search for financial section IDs in html
const finSecIds = [];
const idMatches = html.matchAll(/id="(fin[a-zA-Z0-9_-]+|cls[a-zA-Z0-9_-]+|drawer[a-zA-Z0-9_-]+|count[a-zA-Z0-9_-]+|treasury[a-zA-Z0-9_-]+|tb[a-zA-Z0-9_-]+)"/g);
for (const m of idMatches) {
  if (!finSecIds.includes(m[1])) {
    finSecIds.push(m[1]);
  }
}

// Search for financial modals
const modalMatches = html.matchAll(/<div[^>]*class="[^"]*modal[^"]*"[^>]*id="([^"]+)"/g);
const modals = [];
for (const m of modalMatches) {
  modals.push(m[1]);
}

// Search for window. financial functions in app.js
const appFuncs = [];
const funcMatches = appJs.matchAll(/window\.([a-zA-Z0-9_]+)\s*=\s*(async\s+)?function/g);
for (const m of funcMatches) {
  if (m[1].toLowerCase().includes('fin') || 
      m[1].toLowerCase().includes('drawer') || 
      m[1].toLowerCase().includes('closing') || 
      m[1].toLowerCase().includes('invoice') || 
      m[1].toLowerCase().includes('payment') || 
      m[1].toLowerCase().includes('treasury') ||
      m[1].toLowerCase().includes('ledger') ||
      m[1].toLowerCase().includes('expense') ||
      m[1].toLowerCase().includes('cash')) {
    appFuncs.push(m[1]);
  }
}

console.log('Financial Modals found:', modals.filter(m => m.toLowerCase().includes('fin') || m.toLowerCase().includes('pay') || m.toLowerCase().includes('clos') || m.toLowerCase().includes('cash') || m.toLowerCase().includes('void') || m.toLowerCase().includes('drawer')));
console.log('Total financial IDs:', finSecIds.length);
console.log('Sample financial IDs:', finSecIds.slice(0, 30));
console.log('Financial app.js functions:', appFuncs);

