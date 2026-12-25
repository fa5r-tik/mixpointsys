const db = require('../db.js');
console.log('--- DB Object keys/methods ---');
const props = Object.getOwnPropertyNames(Object.getPrototypeOf(db)).concat(Object.keys(db));
const financialProps = props.filter(p => 
  /financial|summary|cash|drawer|closing|treasury|expense|ledger|invoice|payment|pricing|cost|calc/i.test(p)
);
console.log(financialProps.sort());

