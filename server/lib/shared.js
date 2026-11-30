'use strict';
// The phone app's parsing modules (src/pkjs) are reused here. In the repo they're
// loaded from ../../src/pkjs; deploy.sh copies them into ../shared for the image.
const fs = require('fs');
const path = require('path');

const candidates = [path.join(__dirname, '..', 'shared'), path.join(__dirname, '..', '..', 'src', 'pkjs')];
const base = candidates.find((d) => fs.existsSync(path.join(d, 'books.js')));
if (!base) throw new Error('Shared parsing modules not found (run deploy.sh or keep server/ inside the app repo)');

module.exports = {
  books: require(path.join(base, 'books')),
  text: require(path.join(base, 'text')),
  Zip: require(path.join(base, 'zip')),
};
