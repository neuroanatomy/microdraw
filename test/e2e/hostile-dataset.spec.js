'use strict';

// A dataset from anywhere runs nothing on this site, in the viewer or the
// embed viewer. Each payload would only set window.__ran.
const http = require('http');
const sinon = require('sinon');
const { assert } = require('chai');
const U = require('../mocha.test.util');
const H = require('./helpers');
const guard = require('../../app/routes/publicFetch');

const RUN = 'window.__ran = true';
const size = { width: 512, height: 512, tileSize: 256 };
const FILES = {
  '/test_data/hostile-eval.json': { tileSources: [{ ...size, getTileUrl: `(${RUN}, function(){return ''})` }] },
  '/test_data/hostile-names.json': {
    tileSources: ['/test_data/cat.dzi'],
    names: [`<img src="x:" onerror="${RUN}">`]
  },
  '/test_data/hostile.jsonp': `${RUN}; f({"tileSources":["/test_data/cat.dzi"]})`,
  // OpenSeadragon would load this entry with a <script> ($.jsonp), as it
  // loads any tile source address ending in .js (S1e)
  '/test_data/hostile-entry.js': RUN
};
// the entry as an absolute address: the browser would load it itself
const scriptDataset = () => ({ tileSources: [U.url('/test_data/hostile-entry.js')] });

const project = U.createProjectWithPermission('e2ehostile', { files: 'view', annotations: 'view' });
// public, as an attacker's own project would be
project.collaborators.list[0].access = { collaborators: 'none', annotations: 'view', files: 'view' };
project.files.list = [
  { source: '/test_data/hostile-eval.json', name: 'hostile' },
  { source: '/test_data/hostile-script.json', name: 'hostile-script' }
];

let context;

// the page asks for the hostile files, which exist only here
const open = async (pageUrl) => {
  const page = await context.newPage();
  await page.setViewport({ width: U.width, height: U.height });
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    const file = pathname === '/test_data/hostile-script.json' ? scriptDataset() : FILES[pathname];
    if (typeof file === 'undefined') {
      request.continue();
    } else {
      request.respond({
        status: 200,
        contentType: pathname.endsWith('.json') ? 'application/json' : 'application/javascript',
        body: typeof file === 'string' ? file : JSON.stringify(file)
      });
    }
  });
  await page.goto(U.url(pageUrl), { waitUntil: 'load' });

  return page;
};

// a full address: the viewer reads it itself, not through /getJson
const viewer = (pathname) => open(`/data?source=${encodeURIComponent(U.url(pathname))}&slice=0`);
const ran = (page) => page.evaluate(() => Boolean(window.__ran));

// eslint-disable-next-line max-statements -- one test per hostile form
describe('a hostile dataset runs nothing', function () {
  before(async function () {
    await U.insertProject(project);
    context = await H.newContext();
  });

  after(async function () {
    try {
      await H.closeContext(context);
    } finally {
      await U.removeProject(project.shortname);
    }
  });

  const sourceError = (page) => page.waitForFunction(() => {
    const dom = window.Microdraw && window.Microdraw.dom;
    const box = dom && dom.querySelector('#sourceError');

    return window.__ran ? 'ran' : box && box.textContent;
  }, { timeout: U.mediumTimeout }).then((handle) => handle.jsonValue());

  it('a getTileUrl with code: the viewer says why it shows nothing', async function () {
    const page = await viewer('/test_data/hostile-eval.json');
    assert.include(await sourceError(page), 'getTileUrl');
    assert.isFalse(await ran(page));
  }).timeout(U.longTimeout);

  it('a getTileUrl with code: the embed viewer shows an error', async function () {
    const page = await open(`/data/embed?source=${encodeURIComponent('/test_data/hostile-eval.json')}`);
    await page.waitForFunction(() => window.__ran || document.body.textContent.includes('could not be loaded'), { timeout: U.mediumTimeout });
    assert.isFalse(await ran(page));
  }).timeout(U.longTimeout);

  it('a .jsonp with code besides its data is refused', async function () {
    const page = await viewer('/test_data/hostile.jsonp');
    const said = await sourceError(page);
    assert.notEqual(said, 'ran', 'the file was run as a script');
    assert.isFalse(await ran(page));
  }).timeout(U.longTimeout);

  // the item OpenSeadragon shows, fully loaded, or the payload run
  const imageShown = (page) => page.waitForFunction(() => {
    const M = window.Microdraw;

    return window.__ran || Boolean(M && M.viewer && M.viewer.world.getItemAt(0) && M.viewer.world.getItemAt(0).getFullyLoaded());
  }, { timeout: U.mediumTimeout });

  it('a .js entry: the viewer says why it shows nothing, and runs nothing (S1e)', async function () {
    const page = await viewer('/test_data/hostile-script.json');
    assert.include(await sourceError(page), 'ending in .js is not supported');
    assert.isFalse(await ran(page));
  }).timeout(U.longTimeout);

  it('a .js entry: the embed viewer shows an error, and runs nothing (S1e)', async function () {
    const page = await open(`/data/embed?source=${encodeURIComponent('/test_data/hostile-script.json')}`);
    await page.waitForFunction(() => window.__ran || document.body.textContent.includes('could not be loaded'), { timeout: U.mediumTimeout });
    assert.isFalse(await ran(page));
  }).timeout(U.longTimeout);

  // a dataset on another site, read through /getJson: here a stand-in on this computer
  describe('through /getJson (S1e)', function () {
    let stand;
    let other;

    before(async function () {
      stand = http.createServer((req, res) => {
        const lists = { '/script.json': scriptDataset(), '/normal.json': { tileSources: [U.url('/test_data/cat.dzi')] } };
        const list = lists[req.url];
        res.writeHead(list ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(list || {}));
      });
      await new Promise((resolve) => { stand.listen(0, '127.0.0.1', resolve); });
      other = `http://hostile.test:${stand.address().port}`;
      // hostile.test is, for the test, a public name of this computer
      sinon.stub(guard, 'lookup').resolves([{ address: '127.0.0.1', family: 4 }]);
      sinon.stub(guard, 'isRefusedAddress').callsFake((address) => address !== '127.0.0.1' && guard.isRefusedAddress.wrappedMethod(address));
    });

    after(function () {
      sinon.restore();
      stand.close();
    });

    const throughGetJson = async (pathname) => {
      const page = await context.newPage();
      await page.setViewport({ width: U.width, height: U.height });
      await page.setRequestInterception(true);
      const getJson = [];
      page.on('request', (request) => {
        const { pathname: p } = new URL(request.url());
        if (p === '/getJson') { getJson.push(request.url()); }
        if (p === '/test_data/hostile-entry.js') {
          request.respond({ status: 200, contentType: 'application/javascript', body: RUN });
        } else {
          request.continue();
        }
      });
      await page.goto(U.url(`/data?source=${encodeURIComponent(other + pathname)}&slice=0`), { waitUntil: 'load' });

      return { page, getJson };
    };

    it('a .js entry: the viewer says why it shows nothing, and runs nothing', async function () {
      const { page, getJson } = await throughGetJson('/script.json');
      assert.include(await sourceError(page), 'ending in .js is not supported');
      assert.isFalse(await ran(page));
      assert.lengthOf(getJson, 1);
    }).timeout(U.longTimeout);

    it('a normal dataset still shows', async function () {
      const { page, getJson } = await throughGetJson('/normal.json');
      await imageShown(page);
      assert.isFalse(await ran(page));
      assert.lengthOf(getJson, 1);
    }).timeout(U.longTimeout);
  });

  it('a slice name with HTML is shown as text', async function () {
    const page = await viewer('/test_data/hostile-names.json');
    // the slice shown with its image, or the payload run
    await imageShown(page);
    assert.isFalse(await ran(page), 'the name was read as HTML');
    const shown = await page.evaluate(() => {
      const el = window.Microdraw.dom.querySelector('#slice-number');

      return { text: el.textContent, elements: el.children.length };
    });
    assert.include(shown.text, '<img src="x:"');
    assert.equal(shown.elements, 0);
    assert.isFalse(await ran(page));
  }).timeout(U.longTimeout);
});
