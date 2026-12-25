const { exec } = require('child_process');
const path = require('path');

const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const userData = path.join(process.env.TEMP, 'EdgeKioskPOS');
const fileUri = path.join(__dirname, 'test_rendered_receipt.html');

const cmd = `"${edgePath}" --kiosk-printing --user-data-dir="${userData}" --window-position=-2000,-2000 --window-size=10,10 "${fileUri}"`;

console.log('Sending modern receipt to Edge Kiosk Print...');
exec(cmd, (err) => {
  if (err) console.error('Edge print error:', err);
  else console.log('Edge finished printing and closed cleanly!');
});
