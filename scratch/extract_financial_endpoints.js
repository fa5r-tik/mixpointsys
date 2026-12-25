const fs = require('fs');

const serverContent = fs.readFileSync('server.js', 'utf8');
const lines = serverContent.split('\n');

const finRoutes = [];
let capturing = false;
let currentRoute = null;

lines.forEach((line, index) => {
  const match = line.match(/app\.(get|post|put|delete|patch)\(\s*['"](\/api\/financial\/[^'"]+|\/api\/invoices[^'"]*|\/api\/admin\/[^'"]*|\/api\/customers\/:id\/discount|\/api\/customers\/check-out|\/api\/customers\/:id\/orders[^'"]*)['"]/);
  if (match) {
    finRoutes.push({
      line: index + 1,
      method: match[1].toUpperCase(),
      path: match[2],
      fullLine: line.trim()
    });
  }
});

console.log(`Financial and checkout routes count: ${finRoutes.length}`);
console.log(JSON.stringify(finRoutes, null, 2));

