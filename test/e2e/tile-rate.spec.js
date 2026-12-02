'use strict';

/*
  Both viewers let OpenSeadragon start up to 8 tile requests per screen frame.
  Its default, 1, makes a zoomed view wait for one frame per tile.
*/
const { assert } = require('chai');
const U = require('../mocha.test.util');
const H = require('./helpers');

const SOURCE = '/test_data/cat.json';
const TILES_PER_FRAME = 8;
// the embedded viewer shows a dataset of a project that lets anyone view it
const project = U.createProjectWithPermission('e2etilerate', { files: 'view', annotations: 'view' });
project.collaborators.list[0].access = { collaborators: 'none', annotations: 'view', files: 'view' };
project.files.list = [{ source: SOURCE, name: 'cat' }];

// the value of the viewer, and of the image it has open
const rates = (viewer) => [viewer.maxTilesPerFrame, viewer.world.getItemAt(0).maxTilesPerFrame];
// a slow tile service queues tiles: OpenSeadragon's default of 30 s fails the last ones
const TILE_TIMEOUT = 120000;

describe('Tile requests per frame', () => {
  let context;
  let page;

  before(async function () {
    // eslint-disable-next-line no-invalid-this -- mocha passes the hook context as this
    this.timeout(U.mediumTimeout);
    await U.removeProject(project.shortname);
    await U.insertProject([project]);
    context = await H.newContext();
    page = await context.newPage();
    await page.setViewport({ width: U.width, height: U.height });
  });

  after(async () => {
    try {
      await H.closeContext(context);
    } finally {
      await U.removeProject(project.shortname);
    }
  });

  it('is 8 in the viewer', async () => {
    await H.openData(page, U.url(`/data?source=${SOURCE}&slice=0`));
    const viewer = await page.evaluateHandle(() => window.Microdraw.viewer);
    assert.deepEqual(await page.evaluate(rates, viewer), [TILES_PER_FRAME, TILES_PER_FRAME]);
    assert.equal(await page.evaluate((v) => v.imageLoader.timeout, viewer), TILE_TIMEOUT);
  }).timeout(U.longTimeout);

  it('is 8 in the embedded viewer', async () => {
    await page.goto(U.url(`/data/embed?source=${SOURCE}&project=${project.shortname}&slice=0`), { waitUntil: 'load' });
    await page.waitForFunction(() => window.MicrodrawEmbed &&
      document.getElementById('embed').dataset.state === 'ready' &&
      window.MicrodrawEmbed.viewer.world.getItemCount() > 0, { polling: 50, timeout: U.mediumTimeout });
    const viewer = await page.evaluateHandle(() => window.MicrodrawEmbed.viewer);
    assert.deepEqual(await page.evaluate(rates, viewer), [TILES_PER_FRAME, TILES_PER_FRAME]);
    assert.equal(await page.evaluate((v) => v.imageLoader.timeout, viewer), TILE_TIMEOUT);
  }).timeout(U.longTimeout);
});
