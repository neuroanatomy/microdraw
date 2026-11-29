'use strict';

/*
  The chat/script area is shown as it was last left (text-input-memory.js):
  closed, the script, or the chat, which is the default.
*/
const { assert } = require('chai');
const U = require('../mocha.test.util');
const H = require('./helpers');

const DATA_URL = '/data?source=/test_data/cat.json&slice=0';

const click = async (page, sel) => {
  const button = await page.evaluateHandle((s) => window.Microdraw.dom.querySelector(s), sel);
  await button.click();
};

const state = (page) => page.evaluate(() => {
  const d = window.Microdraw.dom;

  return {
    pressed: Array.from(d.querySelectorAll('#text .mui-pressed')).map((el) => el.id),
    shown: d.querySelector('#textInputBlock').style.display !== 'none',
    script: !d.getElementById('logScript').classList.contains('hidden')
  };
});

describe('The chat/script area is remembered', () => {
  let context;
  let page;

  // each call opens the page again, in the same browser profile
  const reopen = () => H.openData(page, U.url(DATA_URL));

  before(async function () {
    // eslint-disable-next-line no-invalid-this -- mocha passes the hook context as this
    this.timeout(U.mediumTimeout);
    context = await H.newContext();
    page = await context.newPage();
    await page.setViewport({ width: U.width, height: U.height });
    await reopen();
  });

  after(async () => {
    await H.closeContext(context);
  });

  it('shows the chat when nothing is remembered', async () => {
    assert.deepEqual(await state(page), { pressed: ['bubble'], shown: true, script: false });
  }).timeout(U.shortTimeout);

  it('stays closed once closed', async () => {
    await click(page, '#bubble');
    const closed = { pressed: [], shown: false, script: false };
    await reopen();
    assert.deepEqual(await state(page), closed);
    // again: restoring the setting keeps it
    await reopen();
    assert.deepEqual(await state(page), closed);
  }).timeout(U.longTimeout);

  it('shows the script again, without focusing it', async () => {
    await click(page, '#script');
    await reopen();
    assert.deepEqual(await state(page), { pressed: ['script'], shown: true, script: true });
    // in the viewer's shadow root on /data
    assert.isTrue(await page.evaluate(() => window.Microdraw.dom.activeElement === null));
  }).timeout(U.mediumTimeout);

  it('shows the chat again once reopened', async () => {
    await click(page, '#bubble');
    await reopen();
    assert.deepEqual(await state(page), { pressed: ['bubble'], shown: true, script: false });
  }).timeout(U.mediumTimeout);
});
