const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');

const testHtml = path.join(__dirname, 'test_close.html');
fs.writeFileSync(testHtml, '<html><script>window.onload=function(){window.close();};</script><body>test</body></html>');

const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const userData = path.join(process.env.TEMP, 'EdgeTestClose');
const cmd = `"${edgePath}" --kiosk-printing --user-data-dir="${userData}" "${testHtml}"`;

console.log("Launching Edge...");
const child = exec(cmd, (err) => {
  console.log("Edge process exited!");
});

setTimeout(() => {
  console.log("Checking if still alive after 3s...");
  process.exit(0);
}, 3000);
