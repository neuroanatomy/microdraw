/* eslint-disable max-statements, max-lines-per-function -- one test per refusal, with the stand-in's answers */
'use strict';

// GET /brainmaps-tile computes a brainmaps.org tile number from the level, x
// and y, and fetches that tile from brainmaps.org only (S1f). Here a stand-in
// for brainmaps.org on this computer.
const http = require('http');
const chai = require('chai');
const chaiHttp = require('chai-http');
const sinon = require('sinon');
const U = require('../mocha.test.util');
const guard = require('../../app/routes/publicFetch');
const { brainmaps } = require('../../app/routes/brainmapsTile');

chai.use(chaiHttp);
const { assert } = chai;

const SECRET = '<script>window.__ran = true</script>';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
const PHP = '/TiledAnnot/indexImageFetch.php';

describe('GET /brainmaps-tile (S1f)', function () {
  let stand;
  let port;
  const asked = [];
  const realBase = brainmaps.BASE;
  const realCheck = guard.isRefusedAddress;

  // by tar: what the stand-in answers
  const ANSWERS = {
    'a/image': (res) => res.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(JPEG),
    // what brainmaps.org itself answers
    'a/jpg': (res) => res.writeHead(200, { 'Content-Type': 'image/jpg' }).end(JPEG),
    'a/moved': (res, query) => res.writeHead(301, {
      Location: `http://brainmaps.test:${port}${PHP}?tarName=a/image&tile=${query.get('tile')}`
    }).end(),
    'a/loop': (res, query) => res.writeHead(301, { Location: `${PHP}?${query}` }).end(),
    'a/away': (res) => res.writeHead(301, { Location: `http://elsewhere.test:${port}${PHP}?tarName=a/image&tile=0` }).end(),
    'a/page': (res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(SECRET),
    'a/svg': (res) => res.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end(`<svg>${SECRET}</svg>`),
    'a/missing': (res) => res.writeHead(404, { 'Content-Type': 'text/html' }).end(SECRET)
  };

  before(function (done) {
    stand = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      asked.push({ host: req.headers.host, url: req.url });
      (ANSWERS[url.searchParams.get('tarName')] || ((r) => r.writeHead(404).end()))(res, url.searchParams);
    });
    stand.listen(0, '127.0.0.1', () => {
      ({ port } = stand.address());
      done();
    });
  });
  after(function () {
    stand.close();
  });
  beforeEach(function () {
    asked.length = 0;
    brainmaps.BASE = `http://brainmaps.test:${port}${PHP}`;
    // brainmaps.test and elsewhere.test are, for the test, public names of this computer
    sinon.stub(guard, 'lookup').resolves([{ address: '127.0.0.1', family: 4 }]);
    sinon.stub(guard, 'isRefusedAddress').callsFake((address) => address !== '127.0.0.1' && realCheck(address));
  });
  afterEach(function () {
    sinon.restore();
    brainmaps.BASE = realBase;
  });

  const get = (query) => chai.request(U.serverURL).get('/brainmaps-tile')
    .query(query)
    .buffer(true)
    .parse((res, done) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });
  const tile = (query) => get({ tar: 'a/image', min: '8', max: '14', cols: '64', rows: '64', ...query });

  const assertText = (res, status) => {
    assert.equal(res.status, status);
    assert.match(res.headers['content-type'], /^text\/plain/);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.include(res.headers['content-security-policy'], 'sandbox');
    assert.notInclude(res.body.toString(), 'script');
  };

  it('the default server is brainmaps.org, over https', function () {
    assert.equal(realBase, 'https://brainmaps.org/TiledAnnot/indexImageFetch.php');
  });

  it('answers the image, with the inert headers', async function () {
    const res = await tile({ l: '8', x: '0', y: '0' });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'image/jpeg');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.include(res.headers['content-security-policy'], 'sandbox');
    assert.deepEqual(res.body, JPEG);
    assert.deepEqual(asked, [{ host: `brainmaps.test:${port}`, url: `${PHP}?tarName=a/image&tile=0` }]);
  });

  it('relays brainmaps\' image/jpg as image/jpeg', async function () {
    const res = await tile({ tar: 'a/jpg', l: '8', x: '0', y: '0' });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'image/jpeg');
    assert.deepEqual(res.body, JPEG);
  });

  // rm316-nissl.json's own arrays: L[k] where level k starts, W[k] its
  // columns; and the rows of the highest level, ceil(height / 256)
  const IMAGES = {
    square: { max: 20, cols: 4096, rows: 4096, L: [0, 1, 5, 21, 85, 341, 1365, 5461, 21845, 87381, 349525, 1398101, 5592405] },
    '64 x 59': { max: 14, cols: 64, rows: 59, L: [0, 1, 5, 21, 85, 325, 1285], W: [1, 2, 4, 8, 16, 32, 64] },
    '76 x 68': { max: 15, cols: 76, rows: 68, L: [0, 1, 5, 14, 39, 129, 452, 1744], W: [1, 2, 3, 5, 10, 19, 38, 76] },
    '132 x 159, taller than wide': {
      max: 16, cols: 132, rows: 159, L: [0, 1, 5, 14, 39, 129, 469, 1789, 7069], W: [1, 2, 3, 5, 9, 17, 33, 66, 132]
    },
    '316 x 202': {
      max: 17, cols: 316, rows: 202, L: [0, 1, 3, 9, 29, 99, 359, 1399, 5428, 21386], W: [1, 2, 3, 5, 10, 20, 40, 79, 158, 316]
    }
  };
  for (const [name, image] of Object.entries(IMAGES)) {
    it(`the number at each level, ${name}: L[k] + y * W[k] + x`, async function () {
      const { L, max, cols, rows } = image;
      const W = image.W || L.map((v, k) => 2 ** k);
      const expected = [];
      for (let k = 0; k < L.length; k++) {
        const lastRow = (k + 1 < L.length ? (L[k + 1] - L[k]) / W[k] : rows) - 1;
        const at = { min: '8', max: String(max), cols: String(cols), rows: String(rows), l: String(8 + k) };
        // the corners of the level
        for (const [x, y] of [[0, 0], [W[k] - 1, 0], [0, lastRow], [W[k] - 1, lastRow]]) {
          // eslint-disable-next-line no-await-in-loop -- one after the other
          const res = await tile({ ...at, x: String(x), y: String(y) });
          assert.equal(res.status, 200);
          expected.push(`${PHP}?tarName=a/image&tile=${L[k] + y * W[k] + x}`);
        }
        // and one past them
        // eslint-disable-next-line no-await-in-loop -- one after the other
        assertText(await tile({ ...at, x: String(W[k]), y: '0' }), 400);
        // eslint-disable-next-line no-await-in-loop -- one after the other
        assertText(await tile({ ...at, x: '0', y: String(lastRow + 1) }), 400);
      }
      assert.deepEqual(asked.map((a) => a.url), expected);
    });
  }

  describe('refuses, asking nothing of brainmaps', function () {
    const REFUSED = {
      'no tar': { tar: null },
      'an empty tar': { tar: '' },
      'a tar with ..': { tar: 'a/../b' },
      'a tar with a space': { tar: 'a b' },
      'a tar with &': { tar: 'a&tile=1' },
      'a tar with %': { tar: 'a%2e' },
      'a tar with a backtick': { tar: 'a`b' },
      'a tar too long': { tar: 'a'.repeat(201) },
      'two tars': { tar: ['a/image', 'a/image'] },
      'no l': { l: null },
      'a negative x': { x: '-1' },
      'a fraction': { y: '1.5' },
      'an exponent': { l: '1e1' },
      'hexadecimal': { x: '0x1' },
      'a space': { x: ' 1' },
      'l below min': { l: '7' },
      'l above max': { l: '15' },
      'max more than min + 12': { max: '21', cols: '1', rows: '1' },
      'max below min': { max: '7' },
      'no rows': { rows: null },
      'rows 0': { rows: '0' },
      'rows more than 2^(max - min)': { rows: '65' },
      'x at W[k]': { l: '10', x: '4' },
      'y at R[k]': { l: '10', y: '4' },
      'no cols': { cols: null },
      'cols 0': { cols: '0' },
      'cols more than 2^(max - min)': { cols: '65' },
      'x past a narrower image': { cols: '76', max: '15', l: '12', x: '10' },
      'y past a less tall image': { rows: '60', l: '12', y: '15' }
    };
    for (const [name, query] of Object.entries(REFUSED)) {
      it(name, async function () {
        const parameters = { tar: 'a/image', min: '8', max: '14', cols: '64', rows: '64', l: '9', x: '0', y: '0', ...query };
        Object.keys(parameters).forEach((key) => parameters[key] === null && delete parameters[key]);
        const res = await get(parameters);
        assertText(res, 400);
        assert.deepEqual(asked, []);
      });
    }
  });

  it('follows a 301 to brainmaps, then answers the image', async function () {
    const res = await get({ tar: 'a/moved', min: '8', max: '14', cols: '64', rows: '64', l: '9', x: '1', y: '1' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, JPEG);
    assert.deepEqual(asked.map((a) => a.url), [`${PHP}?tarName=a/moved&tile=4`, `${PHP}?tarName=a/image&tile=4`]);
  });

  it('follows 2 redirects, not 3', async function () {
    assertText(await get({ tar: 'a/loop', min: '8', max: '14', cols: '64', rows: '64', l: '8', x: '0', y: '0' }), 502);
    assert.lengthOf(asked, 3);
  });

  it('refuses a redirect to another server', async function () {
    assertText(await get({ tar: 'a/away', min: '8', max: '14', cols: '64', rows: '64', l: '8', x: '0', y: '0' }), 502);
    assert.deepEqual(asked.map((a) => a.host), [`brainmaps.test:${port}`]);
  });

  it('a page is not relayed: our plain text', async function () {
    assertText(await get({ tar: 'a/page', min: '8', max: '14', cols: '64', rows: '64', l: '8', x: '0', y: '0' }), 502);
  });

  it('nor an SVG image, which can hold scripts', async function () {
    assertText(await get({ tar: 'a/svg', min: '8', max: '14', cols: '64', rows: '64', l: '8', x: '0', y: '0' }), 502);
  });

  it('an error status is ours, without the answer', async function () {
    assertText(await get({ tar: 'a/missing', min: '8', max: '14', cols: '64', rows: '64', l: '8', x: '0', y: '0' }), 502);
  });

  it('brainmaps on an internal address is refused (S1a)', async function () {
    guard.isRefusedAddress.restore();
    assertText(await tile({ l: '8', x: '0', y: '0' }), 403);
    assert.deepEqual(asked, []);
  });
});
