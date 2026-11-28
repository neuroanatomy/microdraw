'use strict';

// The tiles of brainmaps.org datasets (rm316-nissl.json). Their getTileUrl
// computed a tile number in the browser, which D42 no longer runs: the number
// is computed here, from the level, x and y, and the tile fetched from
// brainmaps.org only (S1f). scripts/rewrite-brainmaps-dataset.js writes the
// datasets' getTileUrl as /brainmaps-tile addresses.

const log = require('../log');
const { inertHeaders, sendText, sendFailure } = require('./relayed');
// only public addresses, with size and time limits (S1a)
const publicFetch = require('./publicFetch');

const brainmaps = {
  // the only server asked; replaced by the tests with a stand-in
  BASE: 'https://brainmaps.org/TiledAnnot/indexImageFetch.php'
};

// brainmaps answers http with a 301 to https
const MAX_REDIRECTS = 2;
// levels above the dataset's lowest: up to 2^12 tiles a side at the highest
const MAX_K = 12;
// a tar file's path, as the datasets name it: HBP4/m.mulatta/cor/rm316-nissl/0001/0001
const TAR = /^[A-Za-z0-9._\-/]{1,200}$/;
const LEVEL = /^\d{1,2}$/;
const POSITION = /^\d{1,4}$/;
// what a tile may be: no SVG, which can hold scripts. brainmaps answers
// image/jpg, which is not a registered type: it is relayed as image/jpeg
const IMAGE = /^\s*image\/(jpeg|jpg|png|gif|webp)\s*(;|$)/i;

const answerError = (status, message) => Object.assign(new Error(message), { status });

/**
 * @param {string} tar A tar file's path
 * @returns {boolean} True if it is one /brainmaps-tile asks for
 */
const isTar = (tar) => typeof tar === 'string' && TAR.test(tar) && !tar.split('/').includes('..');

/**
 * @param {number} a A whole number
 * @param {number} b A whole number, above 0
 * @returns {number} a / b, rounded up
 */
const ceilDiv = (a, b) => Math.floor((a + b - 1) / b);

/**
 * How many columns or rows of tiles a level has: those of the highest level,
 * halved and rounded up at each level below
 * @param {number} count The columns or rows at the highest level, K
 * @param {number} K The highest level, from the lowest
 * @param {number} k The level, from the lowest
 * @returns {number} The columns or rows at level k
 */
const sizeAt = (count, K, k) => ceilDiv(count, 2 ** (K - k));

/**
 * brainmaps' number of a tile: the tiles of the levels below, then row by
 * row. W[k] and R[k] are level k's columns and rows; L[0] = 0 and
 * L[k + 1] = L[k] + W[k] * R[k]; the number is L[k] + y * W[k] + x.
 * @param {{K: number, cols: number, rows: number}} image The highest level,
 *   from the lowest (0 to MAX_K), and its columns and rows (1 to 2^K)
 * @param {number} k The level, from the lowest (0 to K)
 * @param {number} x The column (0 to W[k] - 1)
 * @param {number} y The row (0 to R[k] - 1)
 * @returns {number} The number
 */
const tileNumber = ({ K, cols, rows }, k, x, y) => {
  let before = 0;
  for (let i = 0; i < k; i++) {
    before += sizeAt(cols, K, i) * sizeAt(rows, K, i);
  }

  return before + y * sizeAt(cols, K, k) + x;
};

/**
 * The tar file and the tile number a request asks for
 * @param {object} query The request's query
 * @returns {{tar: string, number: number}} Them; throws a 400 if anything is not in range
 */
// eslint-disable-next-line max-statements -- one check per parameter
const readQuery = (query) => {
  const { tar } = query;
  if (!isTar(tar)) {
    throw answerError(400, 'tar must be a path of letters, digits and ._-/');
  }
  const integer = (name, pattern) => {
    const value = query[name];
    if (typeof value !== 'string' || !pattern.test(value)) {
      throw answerError(400, name + ' must be a whole number');
    }

    return Number(value);
  };
  const min = integer('min', LEVEL);
  const K = integer('max', LEVEL) - min;
  if (K < 0 || K > MAX_K) {
    throw answerError(400, 'max must be min to min + ' + MAX_K);
  }
  const [cols, rows] = [integer('cols', POSITION), integer('rows', POSITION)];
  if (cols < 1 || cols > 2 ** K || rows < 1 || rows > 2 ** K) {
    throw answerError(400, 'cols and rows must be 1 to ' + (2 ** K));
  }
  const k = integer('l', LEVEL) - min;
  if (k < 0 || k > K) {
    throw answerError(400, 'l must be min to max');
  }
  const x = integer('x', POSITION);
  const y = integer('y', POSITION);
  if (x >= sizeAt(cols, K, k) || y >= sizeAt(rows, K, k)) {
    throw answerError(400, 'x or y is outside the image at this level');
  }

  return { tar, number: tileNumber({ K, cols, rows }, k, x, y) };
};

/**
 * Fetch from brainmaps, following redirects only on its own server
 * @param {string} address The tile's address
 * @param {number} left How many more redirects to follow
 * @returns {Promise<{statusCode: number, headers: object, body: Buffer}>} The answer
 */
const fetchTile = async (address, left) => {
  const answer = await publicFetch.fetchPublic(address);
  const location = [301, 302, 303, 307, 308].includes(answer.statusCode) && answer.headers.location;
  if (!location) {
    return answer;
  }
  if (left === 0) {
    throw answerError(502, 'brainmaps: too many redirects');
  }
  const next = URL.parse(location, address);
  // http to https is fine; another server is not
  if (!next || next.host !== new URL(brainmaps.BASE).host || !['http:', 'https:'].includes(next.protocol)) {
    throw answerError(502, 'brainmaps redirected to another server');
  }

  return fetchTile(next.href, left - 1);
};

/**
 * Answer with brainmaps' tile, if it is one
 * @param {object} res The answer
 * @param {{statusCode: number, headers: object, body: Buffer}} answer What brainmaps answered
 * @returns {void}
 */
const relayTile = (res, { statusCode, headers, body }) => {
  const type = headers['content-type'] || '';
  if (statusCode !== 200) {
    return sendText(res, 502, 'brainmaps answered ' + statusCode);
  }
  const image = IMAGE.exec(type);
  if (!image) {
    return sendText(res, 502, 'brainmaps did not answer with an image');
  }
  const subtype = image[1].toLowerCase();
  res.set(inertHeaders());
  // setHeader: res.set would add a charset
  res.status(200).setHeader('content-type', 'image/' + (subtype === 'jpg' ? 'jpeg' : subtype));
  res.end(body);
};

module.exports = (app) => {
  app.get('/brainmaps-tile', async (req, res) => {
    let asked;
    try {
      asked = readQuery(req.query);
      // the tar path has only characters that need no escaping
      relayTile(res, await fetchTile(`${brainmaps.BASE}?tarName=${asked.tar}&tile=${asked.number}`, MAX_REDIRECTS));
    } catch (err) {
      if (asked) {
        (req.log || log).warn({ err, tar: asked.tar, tile: asked.number }, 'cannot fetch a brainmaps tile');
      }
      sendFailure(res, err);
    }
  });
};

module.exports.brainmaps = brainmaps;
module.exports.tileNumber = tileNumber;
module.exports.sizeAt = sizeAt;
module.exports.readQuery = readQuery;
module.exports.isTar = isTar;
module.exports.MAX_K = MAX_K;
