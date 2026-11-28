/* eslint-disable max-statements, max-lines-per-function, no-template-curly-in-string -- getTileUrl strings, as datasets hold them */
'use strict';

// scripts/rewrite-brainmaps-dataset.js writes rm316-nissl.json's getTileUrl
// code, which computes a brainmaps.org tile number, as /brainmaps-tile
// addresses that page-helpers.js' tileUrlFunction reads (S1f).
const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFile } = require('child_process');
const { assert } = require('chai');
const { tileUrlFunction } = require('../../app/public/js/page-helpers');
const { readQuery } = require('../../app/routes/brainmapsTile');
const { rewrite } = require('../../scripts/rewrite-brainmaps-dataset');

const script = path.join(__dirname, '../../scripts/rewrite-brainmaps-dataset.js');

// an entry's getTileUrl, in rm316-nissl.json's form
const brainmapsCode = ({ min = 8, L, W, tar }) => `(l,x,y)=>{l-=${min};const L=[${L}];const W=[${W}];` +
  'const n=L[l]+y*W[l]+x;return `/image?url=http://brainmaps.org/TiledAnnot/indexImageFetch.php%3FtarName=' +
  `${tar}%26tile=\${n}\`};`;
const entry = ({ width, height, maxLevel, tileSize = 256 }, code) => ({
  height,
  width,
  tileSize,
  minLevel: 8,
  maxLevel,
  getTileUrl: code
});

// four entries of rm316-nissl.json, maxLevel 14 to 17: their sizes and arrays
const TARS = ['0001', '0003', '0469', '0101'].map((slice) => `HBP4/m.mulatta/cor/rm316-nissl/${slice}/${slice}`);
const REAL = [
  // 64 columns, 59 rows
  { width: 16339, height: 14982, maxLevel: 14, L: [0, 1, 5, 21, 85, 325, 1285], W: [1, 2, 4, 8, 16, 32, 64] },
  // 76 columns, 68 rows
  { width: 19223, height: 17154, maxLevel: 15, L: [0, 1, 5, 14, 39, 129, 452, 1744], W: [1, 2, 3, 5, 10, 19, 38, 76] },
  // 132 columns, 159 rows: taller than wide
  { width: 33640, height: 40544, maxLevel: 16, L: [0, 1, 5, 14, 39, 129, 469, 1789, 7069], W: [1, 2, 3, 5, 9, 17, 33, 66, 132] },
  // 316 columns, 202 rows
  {
    width: 80737,
    height: 51536,
    maxLevel: 17,
    L: [0, 1, 3, 9, 29, 99, 359, 1399, 5428, 21386],
    W: [1, 2, 3, 5, 10, 20, 40, 79, 158, 316]
  }
];
const FORMS = REAL.map((real, i) => entry(real, brainmapsCode({ ...real, tar: TARS[i] })));
const SIZES = ['cols=64&rows=59', 'cols=76&rows=68', 'cols=132&rows=159', 'cols=316&rows=202'];
const OTHER = { width: 512, height: 512, tileSize: 256, getTileUrl: 'function (l, x, y) { return `https://tiles.example.org/${l}/${x}_${y}.jpg`; }' };
const dataset = (tileSources) => JSON.stringify({
  tileSources: ['/test_data/cat.dzi', ...tileSources, OTHER, { type: 'ome-zarr', url: 'a.zarr' }],
  names: ['cat', 'slice 1', 'slice 2', 'slice 3', 'slice 4', 'other', 'zarr'],
  pixelsPerMeter: 1000
}, null, 2);

// the number the old code asks for
const oldNumber = (code, l, x, y) => Number(vm.runInNewContext(code)(l, x, y).match(/tile=(\d+)$/)[1]);
// the number /brainmaps-tile computes for an address, or why it refuses it
const newNumber = (address) => {
  try {
    return readQuery(Object.fromEntries(new URL(address, 'http://x').searchParams)).number;
  } catch (err) {
    return err.message;
  }
};

describe('scripts/rewrite-brainmaps-dataset.js (S1f)', function () {
  const input = dataset(FORMS);

  it('rewrites the four forms, as addresses tileUrlFunction reads', function () {
    const { text, count } = rewrite(input);
    assert.equal(count, 4);
    const out = JSON.parse(text);
    out.tileSources.slice(1, 5).forEach((source, i) => {
      assert.match(source.getTileUrl, /^function\(l,x,y\)\{return `\/brainmaps-tile\?tar=/);
      const url = tileUrlFunction(source.getTileUrl)(10, 3, 2);
      assert.equal(url, `/brainmaps-tile?tar=${TARS[i]}&min=8&max=${14 + i}&${SIZES[i]}&l=10&x=3&y=2`);
    });
  });

  it('each address asks for the tile the old code named, at every level', function () {
    const out = JSON.parse(rewrite(input).text);
    FORMS.forEach((form, i) => {
      const read = tileUrlFunction(out.tileSources[i + 1].getTileUrl);
      const { L, W } = REAL[i];
      for (let k = 0; k < L.length; k++) {
        const l = form.minLevel + k;
        // the last level's rows: what is left of the image
        const rows = k + 1 < L.length ? (L[k + 1] - L[k]) / W[k] : Math.ceil(form.height / form.tileSize);
        const [w, r] = [W[k] - 1, rows - 1];
        for (const [x, y] of [[0, 0], [w, 0], [0, r], [w, r], [Math.floor(w / 2), Math.floor(r / 2)]]) {
          assert.equal(newNumber(read(l, x, y)), oldNumber(form.getTileUrl, l, x, y), `entry ${i}, level ${l}, ${x}, ${y}`);
        }
        // one past the last column or row is refused
        assert.include(newNumber(read(l, w + 1, 0)), 'outside');
        assert.include(newNumber(read(l, 0, r + 1)), 'outside');
      }
    });
  });

  it('everything else stays as it is, byte for byte', function () {
    const { text } = rewrite(input);
    const out = JSON.parse(text);
    let back = text;
    FORMS.forEach((form, i) => {
      back = back.replace(JSON.stringify(out.tileSources[i + 1].getTileUrl), JSON.stringify(form.getTileUrl));
    });
    assert.equal(back, input);
    assert.deepEqual(out.tileSources[5], OTHER);
  });

  it('a minified file stays minified', function () {
    const minified = JSON.stringify(JSON.parse(input));
    const { text } = rewrite(minified);
    assert.notInclude(text, '\n');
    assert.equal(JSON.parse(text).pixelsPerMeter, 1000);
  });

  describe('refuses an entry that does not match, writing nothing', function () {
    const ex = { ...REAL[1], tar: TARS[1] };
    const code = brainmapsCode(ex);
    const REFUSED = {
      'a W that does not match the width': entry(ex, brainmapsCode({ ...ex, W: [1, 2, 3, 5, 10, 19, 38, 77] })),
      'an L that does not match the height': entry(ex, brainmapsCode({ ...ex, L: [0, 1, 5, 14, 39, 129, 452, 1745] })),
      'a width that does not match W': entry({ ...ex, width: 19223 + 256 }, code),
      'a height that does not match L': entry({ ...ex, height: 17154 - 512 }, code),
      'square arrays for an image that is not': entry(ex, brainmapsCode({ ...ex, L: [0, 1, 5, 21, 85, 341, 1365, 5461], W: [1, 2, 4, 8, 16, 32, 64, 128] })),
      'another tileSize': entry({ ...ex, tileSize: 512 }, code),
      'a tileSize of 0': entry({ ...ex, tileSize: 0 }, code),
      'a tileSize that is a fraction': entry({ ...ex, tileSize: 255.5 }, code),
      'a tileSize as text': entry({ ...ex, tileSize: '256' }, code),
      'no height': entry({ ...ex, height: null }, code),
      'l-= that is not minLevel': entry(ex, brainmapsCode({ ...ex, min: 7 })),
      'fewer values than levels': entry({ ...ex, maxLevel: 16 }, code),
      'more levels than /brainmaps-tile serves': entry({ ...ex, maxLevel: 21 }, code),
      'a tar path with ..': entry(ex, brainmapsCode({ ...ex, tar: 'HBP4/../x' })),
      'another form': entry(ex, 'function (l, x, y) { return "http://brainmaps.org/x?tile=" + (l * x); }'),
      'another address': entry(ex, code.replace('/image?url=', '/getTile?source='))
    };
    for (const [name, bad] of Object.entries(REFUSED)) {
      it(name, function () {
        assert.throws(() => rewrite(dataset([FORMS[1], bad])), /refused, nothing written:\nentry 2: /);
      });
    }
  });

  describe('on the command line', function () {
    let dir;
    const run = (args) => new Promise((resolve) => {
      execFile(process.execPath, [script, ...args], (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
    });
    const exists = (file) => fs.access(file).then(() => true, () => false);
    beforeEach(async function () {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'brainmaps-'));
      await fs.writeFile(path.join(dir, 'in.json'), input);
    });
    afterEach(async function () {
      await fs.rm(dir, { recursive: true, force: true });
    });

    it('writes the rewritten file', async function () {
      const res = await run([path.join(dir, 'in.json'), path.join(dir, 'out.json')]);
      assert.equal(res.code, 0);
      assert.include(res.stdout, '4 entries rewritten');
      assert.equal(await fs.readFile(path.join(dir, 'out.json'), 'utf8'), rewrite(input).text);
    });

    it('never writes over a file, the original included', async function () {
      const res = await run([path.join(dir, 'in.json'), path.join(dir, 'in.json')]);
      assert.equal(res.code, 1);
      assert.equal(await fs.readFile(path.join(dir, 'in.json'), 'utf8'), input);
    });

    it('writes nothing when an entry is refused', async function () {
      const bad = entry(REAL[0], brainmapsCode({ ...REAL[0], min: 7, tar: TARS[0] }));
      await fs.writeFile(path.join(dir, 'bad.json'), dataset([bad]));
      const res = await run([path.join(dir, 'bad.json'), path.join(dir, 'out.json')]);
      assert.equal(res.code, 1);
      assert.include(res.stderr, 'entry 1');
      assert.isFalse(await exists(path.join(dir, 'out.json')));
    });

    it('writes nothing when there is no brainmaps entry', async function () {
      await fs.writeFile(path.join(dir, 'plain.json'), dataset([]));
      const res = await run([path.join(dir, 'plain.json'), path.join(dir, 'out.json')]);
      assert.equal(res.code, 1);
      assert.isFalse(await exists(path.join(dir, 'out.json')));
    });
  });
});
