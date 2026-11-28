/* eslint-disable max-statements -- one page, its requests and what it shows */
'use strict';

// rm316-nissl.json, its getTileUrl rewritten by scripts/rewrite-brainmaps-dataset.js,
// shows its tiles: the viewer reads the getTileUrl, and /brainmaps-tile fetches
// each tile from brainmaps.org, here a stand-in on this computer (S1f).
const fs = require('fs');
const http = require('http');
const path = require('path');
const sinon = require('sinon');
const { assert } = require('chai');
const U = require('../mocha.test.util');
const H = require('./helpers');
const guard = require('../../app/routes/publicFetch');
const { brainmaps } = require('../../app/routes/brainmapsTile');
const { rewrite } = require('../../scripts/rewrite-brainmaps-dataset');

const TILE = fs.readFileSync(path.join(__dirname, '../../app/public/test_data/cat_files/9/0_0.jpeg')); // eslint-disable-line no-sync
const TAR = 'HBP4/m.mulatta/cor/rm316-nissl/0001/0001';
const DATASET = '/test_data/brainmaps-rm316.json';
// three levels; 1, 2 and 3 columns and 1, 2 and 4 rows of tiles
const L = [0, 1, 5];
const W = [1, 2, 3];
const OLD_CODE = `(l,x,y)=>{l-=8;const L=[${L}];const W=[${W}];const n=L[l]+y*W[l]+x;return ` +
  `\`/image?url=http://brainmaps.org/TiledAnnot/indexImageFetch.php%3FtarName=${TAR}%26tile=\${n}\`};`;
const OLD = { tileSources: [{ width: 700, height: 1000, tileSize: 256, minLevel: 8, maxLevel: 10, getTileUrl: OLD_CODE }] };

describe('a brainmaps dataset, rewritten, shows its tiles (S1f)', function () {
  let stand;
  let context;
  const asked = [];
  const realBase = brainmaps.BASE;

  before(async function () {
    stand = http.createServer((req, res) => {
      asked.push(new URL(req.url, 'http://x').searchParams.get('tile'));
      res.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(TILE);
    });
    await new Promise((resolve) => { stand.listen(0, '127.0.0.1', resolve); });
    brainmaps.BASE = `http://brainmaps.test:${stand.address().port}/TiledAnnot/indexImageFetch.php`;
    // brainmaps.test is, for the test, a public name of this computer
    sinon.stub(guard, 'lookup').resolves([{ address: '127.0.0.1', family: 4 }]);
    sinon.stub(guard, 'isRefusedAddress').callsFake((address) => address !== '127.0.0.1' && guard.isRefusedAddress.wrappedMethod(address));
    context = await H.newContext();
  });

  after(async function () {
    sinon.restore();
    brainmaps.BASE = realBase;
    stand.close();
    await H.closeContext(context);
  });

  it('the viewer shows the tiles /brainmaps-tile fetches', async function () {
    const page = await context.newPage();
    await page.setViewport({ width: U.width, height: U.height });
    await page.setRequestInterception(true);
    const dataset = rewrite(JSON.stringify(OLD)).text;
    page.on('request', (request) => (new URL(request.url()).pathname === DATASET
      ? request.respond({ status: 200, contentType: 'application/json', body: dataset })
      : request.continue()));
    const tiles = { ok: [], failed: [] };
    page.on('response', (res) => {
      if (new URL(res.url()).pathname === '/brainmaps-tile') {
        (res.ok() ? tiles.ok : tiles.failed).push(res.url());
      }
    });

    await H.openData(page, U.url(`/data?source=${encodeURIComponent(U.url(DATASET))}&slice=0`));
    await page.waitForFunction(() => {
      const item = window.Microdraw.viewer.world.getItemAt(0);

      return Boolean(item) && item.getFullyLoaded();
    }, { timeout: U.mediumTimeout });

    assert.deepEqual(tiles.failed, []);
    assert.isAbove(tiles.ok.length, 0);
    const size = await page.evaluate(() => window.Microdraw.viewer.world.getItemAt(0).getContentSize());
    assert.deepEqual(size, { x: 700, y: 1000 });
    // the numbers the old code named: brainmaps' own
    const numbers = tiles.ok.map((u) => {
      const q = new URL(u).searchParams;
      const [l, x, y] = ['l', 'x', 'y'].map((name) => Number(q.get(name)));

      return String(L[l - 8] + y * W[l - 8] + x);
    });
    assert.includeMembers(asked, numbers);
    await page.close();
  }).timeout(U.longTimeout);
});
