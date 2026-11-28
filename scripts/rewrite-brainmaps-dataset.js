#!/usr/bin/env node
'use strict';

// rm316-nissl.json's entries compute a brainmaps.org tile number in their
// getTileUrl, which D42 (decisions.md) no longer runs (S1f). This script
// writes each such getTileUrl as an address of /brainmaps-tile, which computes
// the number on the server:
//   (l,x,y)=>{l-=8;const L=[0,1,5,...];const W=[1,2,4,...];const n=L[l]+y*W[l]+x;
//     return `/image?url=http://brainmaps.org/TiledAnnot/indexImageFetch.php%3FtarName=<tar>%26tile=${n}`};
// becomes
//   function(l,x,y){return `/brainmaps-tile?tar=<tar>&min=8&max=14&cols=64&rows=59&l=${l}&x=${x}&y=${y}`}
// (a function, not an arrow: the form page-helpers.js' tileUrlFunction reads).
//
// With K = maxLevel - minLevel, the highest level has cols = ceil(width /
// tileSize) columns and rows = ceil(height / tileSize) rows of tiles; level k
// has W[k] = ceil(cols / 2^(K - k)) columns and R[k] = ceil(rows / 2^(K - k))
// rows. L[k] is where level k's tiles start: L[0] = 0, L[k + 1] = L[k] +
// W[k] * R[k]. /brainmaps-tile computes the same from max, cols and rows.
//
// Each entry is checked first: l-= is the entry's minLevel, L and W have one
// value per level, and each value is the one /brainmaps-tile computes from
// the entry's width, height and tileSize. An
// entry naming brainmaps.org in any other form, or not matching, is refused,
// and nothing is written. Everything else in the file stays as it is, byte
// for byte.

const fs = require('fs').promises;
const { tileUrlFunction } = require('../app/public/js/page-helpers');
const { isTar, tileNumber, sizeAt, MAX_K } = require('../app/routes/brainmapsTile');

const USAGE = `Usage: node scripts/rewrite-brainmaps-dataset.js <in> <out>

Writes <in>'s brainmaps.org entries as /brainmaps-tile addresses to <out>,
which must not exist yet. Refuses the file, writing nothing, if an entry
does not match the formula.`;

const NUMBERS = String.raw`\[\s*(\d+(?:\s*,\s*\d+)*)\s*\]`;
const FORM = new RegExp([
  String.raw`^\s*\(\s*l\s*,\s*x\s*,\s*y\s*\)\s*=>\s*\{`,
  String.raw`\s*l\s*-=\s*(\d+)\s*;`,
  String.raw`\s*const\s+L\s*=\s*${NUMBERS}\s*;`,
  String.raw`\s*const\s+W\s*=\s*${NUMBERS}\s*;`,
  String.raw`\s*const\s+n\s*=\s*L\s*\[\s*l\s*\]\s*\+\s*y\s*\*\s*W\s*\[\s*l\s*\]\s*\+\s*x\s*;`,
  String.raw`\s*return\s*\x60\/image\?url=https?:\/\/brainmaps\.org\/TiledAnnot\/indexImageFetch\.php%3FtarName=([^\x60$%]*)%26tile=\$\{\s*n\s*\}\x60\s*;?`,
  String.raw`\s*\}\s*;?\s*$`
].join(''));

const numbers = (list) => list.split(',').map((n) => Number(n.trim()));

/**
 * Why an entry's getTileUrl does not match the formula
 * @param {object} entry A tileSources entry whose getTileUrl names brainmaps.org
 * @returns {{tar: string, min: number, max: number, cols: number, rows: number}|string} Its tar file, levels, columns and rows, or the reason it is refused
 */
// eslint-disable-next-line max-statements -- one check per line, in order
const readEntry = (entry) => {
  const found = entry.getTileUrl.match(FORM);
  if (!found) {
    return 'not the brainmaps form';
  }
  const [, offset, L, W, tar] = found;
  const min = Number(offset);
  const { minLevel, maxLevel } = entry;
  if (min !== minLevel) {
    return `l-=${offset} is not minLevel (${minLevel})`;
  }
  if (!Number.isInteger(maxLevel) || maxLevel < minLevel || maxLevel - minLevel > MAX_K) {
    return `maxLevel ${maxLevel} is not minLevel to minLevel + ${MAX_K}`;
  }
  const { width, height, tileSize } = entry;
  if (!Number.isInteger(tileSize) || tileSize < 1) {
    return `tileSize ${tileSize} is not a positive whole number`;
  }
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
    return 'width and height must be positive whole numbers';
  }
  const levels = maxLevel - minLevel + 1;
  const [starts, widths] = [numbers(L), numbers(W)];
  if (starts.length !== levels || widths.length !== levels) {
    return `L and W must have ${levels} values, one per level`;
  }
  const image = { K: levels - 1, cols: Math.ceil(width / tileSize), rows: Math.ceil(height / tileSize) };
  if (image.cols > 2 ** image.K || image.rows > 2 ** image.K) {
    return `width and height need more than 2^${image.K} tiles a side`;
  }
  for (let k = 0; k < levels; k++) {
    if (widths[k] !== sizeAt(image.cols, image.K, k) || starts[k] !== tileNumber(image, k, 0, 0)) {
      return `L[${k}] or W[${k}] does not match width, height and tileSize`;
    }
  }
  if (!isTar(tar)) {
    return 'the tar path is not one /brainmaps-tile accepts';
  }

  return { tar, min, max: maxLevel, cols: image.cols, rows: image.rows };
};

/**
 * @param {{tar: string, min: number, max: number, cols: number, rows: number}} entry What readEntry found
 * @returns {string} The new getTileUrl
 */
const tilePath = ({ tar, min, max, cols, rows }) => `/brainmaps-tile?tar=${tar}&min=${min}&max=${max}&cols=${cols}&rows=${rows}`;
const newCode = (read) => `function(l,x,y){return \`${tilePath(read)}&l=\${l}&x=\${x}&y=\${y}\`}`;

/**
 * An entry's new getTileUrl
 * @param {object} entry A tileSources entry whose getTileUrl names brainmaps.org
 * @returns {{code: string}|string} The new getTileUrl, or the reason the entry is refused
 */
const newEntryCode = (entry) => {
  const read = readEntry(entry);
  if (typeof read === 'string') {
    return read;
  }
  const code = newCode(read);
  // the viewer must read it as an address with the level, x and y
  if (tileUrlFunction(code)(read.max, 0, 0) !== `${tilePath(read)}&l=${read.max}&x=0&y=0`) {
    return 'the new getTileUrl is not read as expected';
  }

  return { code };
};

const namesBrainmaps = (entry) => Boolean(entry) && typeof entry === 'object' &&
  typeof entry.getTileUrl === 'string' && entry.getTileUrl.includes('brainmaps.org');

/**
 * The dataset with its brainmaps entries rewritten
 * @param {string} text The dataset file
 * @returns {{text: string, count: number}} The new file and how many entries changed; throws if an entry is refused
 */
// eslint-disable-next-line max-statements -- read, check, replace, check again
const rewrite = (text) => {
  const data = JSON.parse(text);
  const entries = (Array.isArray(data.tileSources) ? data.tileSources : []).filter(namesBrainmaps);
  const found = entries.map(newEntryCode);
  const refused = found.map((f, i) => (typeof f === 'string' ? `entry ${data.tileSources.indexOf(entries[i])}: ${f}` : ''))
    .filter(Boolean);
  if (refused.length > 0) {
    throw new Error('refused, nothing written:\n' + refused.join('\n'));
  }
  const replacements = new Map(entries.map((entry, i) => [entry.getTileUrl, found[i].code]));
  entries.forEach((entry, i) => { entry.getTileUrl = found[i].code; });

  // in the text itself, so that the rest stays as it is
  let result = text;
  for (const [before, after] of replacements) {
    result = result.split(JSON.stringify(before)).join(JSON.stringify(after));
  }
  if (JSON.stringify(JSON.parse(result)) !== JSON.stringify(data)) {
    throw new Error('refused, nothing written: the getTileUrl strings are not written as JSON.stringify writes them');
  }

  return { text: result, count: entries.length };
};

/**
 * @param {Array<string>} args The command line arguments
 * @returns {Promise<number>} The exit code
 */
// eslint-disable-next-line max-statements -- read, rewrite, write, and say so
const main = async (args) => {
  if (args.length !== 2 || args.includes('--help')) {
    console.error(USAGE);

    return args.includes('--help') ? 0 : 2;
  }
  const [input, output] = args;
  try {
    const { text, count } = rewrite(await fs.readFile(input, 'utf8'));
    if (count === 0) {
      console.error('no brainmaps entries: nothing written');

      return 1;
    }
    // never over an existing file, the original included
    await fs.writeFile(output, text, { flag: 'wx' });
    console.log(`${count} entries rewritten, written to ${output}`);

    return 0;
  } catch (err) {
    console.error(err.message);

    return 1;
  }
};

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

module.exports = { rewrite, readEntry, main };
