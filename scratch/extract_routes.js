const fs = require('fs');

const serverContent = fs.readFileSync('server.js', 'utf8');
const lines = serverContent.split('\n');

const routes = [];
lines.forEach((line, index) => {
  const match = line.match(/app\.(get|post|put|delete|patch)\(\s*['"]([^'"]+)['"]/);
  if (match) {
    routes.push({
      line: index + 1,
      method: match[1].toUpperCase(),
      path: match[2],
      fullLine: line.trim()
    });
  }
});

console.log(`Total routes found: ${routes.length}`);
console.log(JSON.stringify(routes, null, 2));

