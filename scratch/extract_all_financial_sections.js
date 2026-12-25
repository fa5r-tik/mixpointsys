const fs = require('fs');

const html = fs.readFileSync('public/index.html', 'utf8');

// Find all buttons in #finModuleNav
const navRegex = /<button[^>]*class="[^"]*fin-mod-btn[^"]*"[^>]*data-section="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g;
let m;
console.log('--- 9 Navigation Tabs in #finModuleNav ---');
while ((m = navRegex.exec(html)) !== null) {
  console.log(`Tab: data-section="${m[1]}" | Label: "${m[2].trim()}"`);
}

// Find all section blocks
const secRegex = /<div[^>]*class="[^"]*fin-section-block[^"]*"[^>]*id="([^"]+)"[^>]*>/g;
console.log('\n--- Section Blocks in Financial Module ---');
while ((m = secRegex.exec(html)) !== null) {
  console.log(`Section: id="${m[1]}"`);
}

