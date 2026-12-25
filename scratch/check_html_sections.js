const fs = require('fs');
const html = fs.readFileSync('./public/index.html', 'utf8');
const lines = html.split('\n');
for (let i = 920; i < 2200; i++) {
  const l = lines[i];
  if (l && (l.includes('<section') || l.includes('class="sub-tab') || l.includes('class="fin-') || l.includes('id="fin') || l.includes('id="sec'))) {
    if (l.includes('id="')) console.log((i+1) + ': ' + l.trim().substring(0, 120));
  }
}

