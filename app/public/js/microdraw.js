/*eslint no-multi-spaces: ["error", { ignoreEOLComments: true }]*/
/*eslint max-statements: ["error", 80]*/
/*eslint max-lines: ["error", 3000]*/
/*eslint no-alert: "off"*/
/* global paper */
/* global PageHelpers */
/*global OpenSeadragon*/
/*global MUI*/
/* exported Microdraw */

/*
  What microdraw.js used jQuery 1.11 for, without jQuery (M4a, 2026-10-13).
  test/e2e/microdraw.requests.spec.js was written on the jQuery version and
  passes unchanged on this one.
*/

/**
 * jQuery.param for a flat object of scalars (all microdraw sends): undefined
 * values left out (jQuery.ajax deep-copies `data` first, which drops them),
 * null as '', keys and values through encodeURIComponent, then %20 as '+'.
 * @param {object} obj Query parameters
 * @returns {string} Query string, without '?'
 */
const jqParam = (obj) => Object.keys(obj)
  .filter((key) => typeof obj[key] !== 'undefined')
  .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(obj[key] === null ? '' : obj[key])}`)
  .join('&')
  .replace(/%20/g, '+');

/**
 * An Error carrying what jQuery passed to its error callbacks.
 * @param {string} textStatus 'error' or 'parsererror'
 * @param {*} errorThrown The status text, or the SyntaxError
 * @param {number} status HTTP status (0 if unreachable)
 * @returns {Error} The error
 */
const jqError = (textStatus, errorThrown, status) => Object.assign(new Error(textStatus), { textStatus, errorThrown, status });

/**
 * A GET for JSON that fails as jQuery.ajax({dataType: 'json'}) did: on a
 * non-2xx status (textStatus 'error', errorThrown the status text), on a body
 * that is not JSON (textStatus 'parsererror', errorThrown the SyntaxError,
 * even with status 200), and when the server cannot be reached ('error', '').
 * jQuery's request headers are kept.
 * @param {string} url URL
 * @param {object} [headers] Extra request headers
 * @returns {Promise<any>} The parsed JSON; rejects with an Error carrying textStatus, errorThrown, status
 */
const jqGetJSON = async (url, headers = {}) => {
  let res;
  try {
    res = await fetch(url, {
      headers: {
        'Accept': 'application/json, text/javascript, */*; q=0.01',
        'X-Requested-With': 'XMLHttpRequest',
        ...headers
      }
    });
  } catch (e) {
    throw jqError('error', '', 0);
  }
  const text = await res.text();
  const ok = (res.status >= 200 && res.status < 300) || res.status === 304;
  if (!ok) {
    throw jqError('error', res.statusText, res.status);
  }
  if (res.status === 204) {
    return undefined; // eslint-disable-line no-undefined
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw jqError('parsererror', e, res.status);
  }
};

/**
 * A .jsonp file, requested as jQuery.ajax({dataType: 'jsonp', jsonpCallback:
 * 'f'}) did (callback=f and a cache buster `_`), but read as data: it is not
 * run as a script (page-helpers.js parseJSONP).
 * @param {string} url URL of the .jsonp file, without query
 * @returns {Promise<any>} The value the file passes to f
 */
const jqGetJSONP = async (url) => {
  const res = await fetch(`${url}?callback=f&_=${Date.now()}`);
  if (!res.ok) {
    throw new Error(`could not load ${url}`);
  }

  return PageHelpers.parseJSONP(await res.text());
};

const Microdraw = (function () {
  const me = {
    debug: 1,
    hostname: window.location.origin,
    wshostname: `${window.location.hostname}:${window.MICRODRAW_WS_PORT || 8080}`,
    secure: window.location.protocol === 'https:',

    ImageInfo: {},               // regions for each sections, can be accessed by the section name. (e.g. me.ImageInfo[me.imageOrder[viewer.current_page()]])
    // regions contain a paper.js path, a unique ID and a name
    imageOrder: [],              // names of sections ordered by their openseadragon page numbers
    currentImage: null,          // name of the current image
    prevImage: null,             // name of the last image
    currentLabelIndex: 0,        // current label to use
    region: null,                // currently selected region (one element of Regions[])
    copyRegion: null,            // clone of the currently selected region for copy/paste
    handle: null,                // currently selected control point or handle (if any)
    selectedTool: null,          // currently selected tool
    viewer: null,                // open seadragon viewer
    isAnimating: false,          // flag indicating whether there an animation going on (zoom, pan)
    navEnabled: true,            // flag indicating whether the navigator is enabled (if it's not, the annotation tools are)
    magicV: 1000,                // resolution of the annotation canvas - is changed automatically to reflect the size of the tileSource
    params: null,                // URL parameters
    source: null,                // data source
    section: null,               // section index in a multi-section dataset
    UndoStack: [],
    RedoStack: [],
    mouseUndo: null,             // tentative undo information.
    shortCuts: [],               // List of shortcuts

    /** true when a region is being drawn */
    newRegionFlag: null,

    /** true when drawing a polygon */
    drawingPolygonFlag: false,

    /** true when an annotation is being loaded */
    annotationLoadingFlag: null,

    /** App configuration object */
    config: {},
    isMac: navigator.platform.match(/Mac/i),
    isIOS: navigator.platform.match(/(iPhone|iPod|iPad)/i),
    tolerance: 4, // tolerance for hit test. This value is divided by paper.view.zoom to make it work across resolutions
    counter: 1,
    tap: false,
    currentColorRegion: null,
    tools : {},

    /*
        Region handling functions
      */

    /**
       * @param {string} msg Message to print to console.
       * @param {int} level Minimum debug level to print.
       * @returns {void}
       */
    debugPrint: function (msg, level) {
      if (me.debug >= level) {
        console.log(msg);
      }
    },

    /**
       * @returns {string} Get a unique random alphanumeric identifier for the region
       */
    regionUID: function () {
      if( me.debug>1 ) { console.log("> regionUID"); }

      return Math.random().toString(16)
        .slice(2);
      //   me.counter = me.ImageInfo[me.currentImage].Regions.reduce(
      //     (a, b) => Math.max(a, Math.floor(b.uid) + 1), me.counter
      //   );
      //   return me.counter;
    },

    /**
       * @param {string} str String to hash
       * @returns {string} A hash
       */
    hash: function (str) {
      const result = str.split("").reduce(function(a, b) {
        a = ((a<<5)-a) + b.charCodeAt(0);

        return a&a;
      }, 0);

      return result;
    },

    /**
       * @desc A path without how it is displayed: `opacity` and `visible` say
       * whether its label or the region itself is hidden in this browser, which
       * is never saved and is no change (2026-11-15). The server compares
       * regions the same way (editorSave.js `withoutDisplay`).
       * @param {Array|string} path A path as exported (['Path', {...}]) or stored
       * @returns {Array|string} The path without `opacity` and `visible`
       */
    withoutDisplay: (path) => {
      if (!Array.isArray(path) || !path[1] || typeof path[1] !== 'object') {
        return path;
      }
      const [type, {opacity, visible, ...props}, ...rest] = path; // eslint-disable-line no-unused-vars

      return [type, props, ...rest];
    },

    sectionValueForHashing: function (section) {
      const value = {
        Regions: [],
        RegionsToRemove: []
      };

      for(const reg of section.Regions) {
        value.Regions.push({
          path: me.withoutDisplay(JSON.parse(reg.path.exportJSON())),
          name: reg.name,
          uid: reg.uid
        });
      }

      for( const uid of section.RegionsToRemove ) {
        value.RegionsToRemove.push(uid);
      }

      return value;
    },

    /**
       * @param {object} value {Regions, RegionsToRemove}, as sectionValueForHashing makes it
       * @returns {string} Its hash, as stored in ImageInfo[slice].Hash
       */
    valueHash: function (value) {
      return me.hash(JSON.stringify({
        Regions: value.Regions,
        RegionsToRemove: value.RegionsToRemove
      })).toString(16);
    },

    sectionHash: function (section) {
      return me.valueHash(me.sectionValueForHashing(section));
    },

    /**
       * @desc The unsaved changes of a section: its annotations differ from
       * those it had when it was loaded or last saved (its Hash). A section
       * never loaded (no Hash) has none. Used by the save tool and when a
       * slice is opened (2026-10-29).
       * @param {object} section An entry of ImageInfo
       * @returns {object|null} {value, h}: what a save sends and its hash; null if unchanged
       */
    sectionChanges: function (section) {
      const value = me.sectionValueForHashing(section);
      const h = me.valueHash(value);
      if (typeof section.Hash !== "undefined" && h !== section.Hash) {
        return {value, h};
      }

      return null;
    },

    /**
       * @desc Produces a color based on a region name.
       * @param {string} name Name of the region.
       * @returns {number} color Default color of the region based on its name.
       */
    regionHashColor: function (name) {
      const color = {};
      let h = me.hash(name);

      // add some randomness
      h = Math.sin(h += 1)*10000;
      h = 0xffffff*(h - Math.floor(h));

      color.red = h & 0xff;
      color.green = (h & 0xff00)>>8;
      color.blue = (h & 0xff0000)>>16;

      return color;
    },

    /**
       * @desc Gets the color for a region based on its name
       * @param {string} name Name of the region.
       * @returns {number} color Color of the region based on its name.
       */
    regionColor: function (name) {
      const color = {};
      for(const {name: rname, color: rcolor} of me.ontology.labels) {
        if(name === rname) {
          [color.red, color.green, color.blue] = rcolor;

          return color;
        }
      }

      // name not found: assign one based on the name
      return me.regionHashColor(name);
    },

    updateLabelDisplay: function () {
      const {color} = me.ontology.labels[me.currentLabelIndex];
      me.dom.querySelector("#color").style["background-color"] = `rgb(${color[0]}, ${color[1]}, ${color[2]})`;
    },

    /**
       * @param {number} uid Unique ID of a region.
       * @returns {object} The region corresponding to the given ID
       */
    findRegionByUID: function (uid) {
      me.debugPrint("> findRegionByUID", 1);

      me.debugPrint( "look for uid: " + uid, 2);
      me.debugPrint( "region array lenght: " + me.ImageInfo[me.currentImage].Regions.length, 2 );
      // if( me.debug > 2 ) console.log( me.ImageInfo );

      for( let i = 0; i < me.ImageInfo[me.currentImage].Regions.length; i += 1 ) {
        // if( parseInt(me.ImageInfo[me.currentImage].Regions[i].uid, 10) === parseInt(uid, 10) ) {
        if( me.ImageInfo[me.currentImage].Regions[i].uid === uid ) {
          me.debugPrint( "region " + me.ImageInfo[me.currentImage].Regions[i].uid + ": ", 2);
          me.debugPrint( me.ImageInfo[me.currentImage].Regions[i], 2 );

          return me.ImageInfo[me.currentImage].Regions[i];
        }
      }
      console.log(`WARNING: Region with unique ID ${uid} not found`);
    },

    /**
       * @param {string} name Name of the region.
       * @param {string} uid Unique ID of the region.
       * @returns {string} str The color of the region.
       */
    regionTag: function (name, uid) {
      if( me.debug>1 ) { console.log("> regionTag"); }

      let str;
      let color = me.regionColor(name);
      if( uid ) {
        const reg = me.findRegionByUID(uid);
        let mult = 1.0;
        if( reg ) {
          mult = 255;
          color = reg.path.fillColor;
        }
        str = `
<div class='region-tag' id='${uid}' style='padding:2px'>
  <img class='eye' title='Region visible' id='eye_${uid}' src='/lib/nwl-components/icons/eyeOpened.svg' />
  <div
    class='region-color'
    style='background-color: rgba(${Math.floor(color.red*mult)}, ${Math.floor(color.green*mult)}, ${Math.floor(color.blue*mult)}, 0.67)'
  ></div>
  <span class='region-name'>${name}</span>
</div>`;
      } else {
        str = `
<div class='region-tag' style='padding:2px'>
<div class='region-color' style='background-color:rgba(${color.red}, ${color.green}, ${color.blue}, 0.67)'></div>
<span class='region-name'>${name}</span>
</div>`;
      }

      return str;
    },

    /**
       * Create a new path from a Paper json object. The path is
       * automatically added to the active project.
       * @param {object} json Paper json object
       * @returns {object} Paper path
       */
    _pathFromJSON: (json) => {
      let path;
      switch(json[0]) {
      case 'Path': {
        path = new paper.Path();
        path.importJSON(json);
        break;
      }
      case 'CompoundPath': {
        path = new paper.CompoundPath();
        path.importJSON(json);
        break;
      }
      }

      return path;
    },

    _textFromJSON: (json) => {
      const text = new paper.PointText();
      text.importJSON(json);

      return text;
    },

    /**
       * @desc The regions of the current slice, their order, names or
       * selection changed: the Regions list of the labels panel shows them
       * again (T002 3.5). Cheap: the list is rebuilt once per frame, and only
       * while the panel is open. Replaces _selectRegionInList, which updated
       * a #regionList that no page has had for years.
       * @returns {void}
       */
    regionsChanged: function () {
      me.syncRectangleLabels();
      if (window.RegionsList) {
        window.RegionsList.schedule();
      }
    },

    /**
       * @param {object} reg A region
       * @returns {boolean} true if it is a rectangle annotation: a rectangle
       * with its own text and colour, not a label of the label set
       */
    isRectangle: (reg) => Boolean(reg) && reg.name === "rectangleAnnotation",

    // the labels of the rectangle annotations follow them (rectangle-labels.js)
    syncRectangleLabels: () => {
      if (!window.RectangleLabels || !window.paper || !paper.project) {
        return;
      }
      const section = me.ImageInfo[me.currentImage];
      window.RectangleLabels.sync((section ? section.Regions : []).filter(me.isRectangle).map((reg) => reg.path));
    },

    /**
       * @desc paper.js' hitTest, with the labels of the rectangle annotations,
       * which are drawn on top: a hit on a label is a hit on its rectangle, or
       * on its corner if one is that close (to resize it)
       * @param {object} point A point, in project coordinates
       * @param {object} options The options of paper.js' hitTest
       * @returns {object|null} The hit result
       */
    hitTest: (point, options) => {
      const id = window.RectangleLabels.pathIdAt(point);
      const reg = id && me.ImageInfo[me.currentImage].Regions.find((r) => r.path.id === id);

      if (!reg) {
        return paper.project.hitTest(point, options);
      }
      const segment = options.segments && reg.path.segments.find((s) => s.point.getDistance(point) <= options.tolerance);

      return segment ? {type: "segment", item: reg.path, segment} : {type: "fill", item: reg.path};
    },

    /**
       * @param {object} point A point, in project coordinates
       * @returns {object|undefined} The rectangle annotation hit at `point`
       */
    rectangleAt: (point) => {
      const hit = me.hitTest(point, {tolerance: me.tolerance/paper.view.zoom, stroke: true, fill: true});

      return me.ImageInfo[me.currentImage].Regions.find((r) => me.isRectangle(r) && hit && r.path === hit.item);
    },

    /**
       * Regions are stored in two places: Microdraw.ImageInfo[].Regions, and
       * paper.project, which paper.js draws. Their order should always be the
       * same (the first region is painted first, at the bottom).
       * @returns {boolean} true if the order is the same
       */
    _isPaperRegionsOrderOk: function () {
      const {Regions: regions} = me.ImageInfo[me.currentImage];
      const {children} = paper.project.activeLayer;

      return regions.every((reg, i) => reg.path === children[i]);
    },

    /**
       * @desc Move a region of the current slice to another place in the
       * paint order: index 0 is painted first (at the bottom), the last index
       * is the top-most. Regions and the paper.js layer change together, with
       * one undo step. Used by the toolbar's back, backward, foreward and
       * front tools and by the Regions list (T002 3.5).
       * @param {object} reg A region of the current slice
       * @param {number} newIndex Its new index, clamped to the list
       * @returns {boolean} true if the region moved
       */
    moveRegion: function (reg, newIndex) {
      const {Regions: regions} = me.ImageInfo[me.currentImage];
      const index = regions.indexOf(reg);
      if (index < 0) {
        console.log("ERROR: cannot find the region to move");

        return false;
      }
      const to = Math.max(0, Math.min(newIndex, regions.length - 1));
      if (to === index) {
        return false;
      }
      if (!me._isPaperRegionsOrderOk()) {
        console.log("ERROR: region order is incorrect");

        return false;
      }
      me.saveUndo(me.getUndo());
      regions.splice(index, 1);
      regions.splice(to, 0, reg);
      reg.path.remove();
      paper.project.activeLayer.insertChild(to, reg.path);
      paper.view.draw();
      me.regionsChanged();

      return true;
    },

    /**
       * @desc Make the region selected
       * @param {object} reg The region to select, or null to deselect allr egions
       * @returns {void}
       */
    selectRegion: function (reg) {
      if( me.debug>1 ) { console.log("> selectRegion"); }

      // Select path
      for( let i = 0; i < me.ImageInfo[me.currentImage].Regions.length; i += 1 ) {
        if( me.ImageInfo[me.currentImage].Regions[i] === reg ) {
          reg.path.selected = true;
          reg.path.fullySelected = true;
          me.region = reg;
        } else {
          me.ImageInfo[me.currentImage].Regions[i].path.selected = false;
          me.ImageInfo[me.currentImage].Regions[i].path.fullySelected = false;
        }
      }
      paper.view.draw();

      me.regionsChanged();

      if(me.debug>1) { console.log("< selectRegion"); }
    },

    /**
       * @param {object} reg The entry in the region's array.
       * @param {string} name Name of the region.
       * @returns {void}
       */
    changeRegionName: function (reg, name) {
      if( me.debug>1 ) { console.log("> changeRegionName"); }
      // a rectangle annotation keeps its name and its own colour
      if (me.isRectangle(reg)) {
        return;
      }

      const color = me.regionColor(name);

      // Update path; the region is shown or hidden as its new label is
      // (a region loaded hidden stayed invisible after a new label, 2026-11-11)
      reg.name = name;
      reg.path.fillColor = 'rgba(' + color.red + ',' + color.green + ',' + color.blue + ',0.5)';
      reg.path.opacity = me.isRegionShown(reg) ? 1 : 0;
      paper.view.draw();
      me.regionsChanged();
    },

    /**
       * @desc Toggle the visibility of a region
       * @param {object} reg The region whose visibility is to toggle
       * @returns {void}
       */
    toggleRegion: function (reg) {
      if( me.region !== null ) {
        if( me.debug>1 ) { console.log("> toggle region"); }

        if( reg.path.fillColor !== null ) {
          reg.path.storeColor = reg.path.fillColor;
          reg.path.fillColor = null;

          reg.path.strokeWidth = 0;
          reg.path.fullySelected = false;
          reg.storeName = reg.name;
          me.dom.querySelector('#eye_' + reg.uid).setAttribute('src', '/lib/nwl-components/icons/eyeClosed.svg');
        } else {
          reg.path.fillColor = reg.path.storeColor;
          reg.path.strokeWidth = 1;
          reg.name = reg.storeName;
          me.dom.querySelector('#eye_' + reg.uid).setAttribute('src', '/lib/nwl-components/icons/eyeOpened.svg');
        }
        paper.view.draw();
        me.dom.querySelector(".region-tag#" + reg.uid + ">.region-name").textContent = reg.name;
      }
    },


    /**
       * @desc Add leading zeros
       * @param {number} number A number
       * @param {length} length The desired length for the resulting string
       * @returns {string} number string padded with zeroes
       */
    pad: function (number, length) {
      let str = String(number);
      while( str.length < length ) { str = '0' + str; }

      return str;
    },

    /**
       * @desc Get current alpha & color values for colorPicker display
       * @param {object} reg The selected region.
       * @returns {void}
       */
    annotationStyle: function (reg) {
      if( me.debug>1 ) { console.log(reg.path.fillColor); }

      if( me.region !== null ) {
        if( me.debug>1 ) { console.log("> changing annotation style"); }

        me.currentColorRegion = reg;
        let {alpha} = reg.path.fillColor.alpha;
        me.dom.querySelector('#alphaSlider').value = alpha*100;
        me.dom.querySelector('#alphaFill').value = parseInt(alpha*100, 10);

        const hexColor = '#'
            + me.pad(( parseInt(reg.path.fillColor.red * 255, 10) ).toString(16), 2)
            + me.pad(( parseInt(reg.path.fillColor.green * 255, 10) ).toString(16), 2)
            + me.pad(( parseInt(reg.path.fillColor.blue * 255, 10) ).toString(16), 2);
        if( me.debug>1 ) { console.log(hexColor); }

        me.dom.querySelector('#fillColorPicker').value = hexColor;

        if( me.dom.querySelector('#colorSelector').style.display === 'none' ) {

          /** @todo On show, populate alpha */
          reg = me.currentColorRegion;
          ({alpha} = reg.path.fillColor);
          me.dom.querySelector('#alphaSlider').value = alpha * 100;
          me.dom.querySelector('#alphaFill').value = alpha * 100;

          me.dom.querySelector('#colorSelector').style.display = 'block';
        } else {
          me.dom.querySelector('#colorSelector').style.display = 'none';
        }
      }
    },

    // uids of the regions hidden with their eye in the Regions list: for this
    // page only, never saved (maintainer, 2026-11-15)
    hiddenRegions: new Set(),

    /**
       * @param {object} reg A region
       * @returns {boolean} true if it is drawn: its label is shown, and it is
       * not hidden by its own eye
       */
    isRegionShown: (reg) => !me.hiddenRegions.has(reg.uid) && Boolean(me._isRegionVisible(reg.name)),

    /**
       * @desc Hide or show one region (the eye of the Regions list). Not an
       * edit: no undo step, and the slice stays unchanged.
       * @param {object} reg A region
       * @param {boolean} hidden true to hide it
       * @returns {void}
       */
    setRegionHidden: (reg, hidden) => {
      if (hidden) {
        me.hiddenRegions.add(reg.uid);
      } else {
        me.hiddenRegions.delete(reg.uid);
      }
      reg.path.opacity = me.isRegionShown(reg) ? 1 : 0;
      paper.view.draw();
      me.regionsChanged();
    },

    _isRegionVisible: function (name) {
      if( me.debug>1 ) { console.log("> isRegionVisible"); }

      if (name === "textAnnotation" || name === "rectangleAnnotation") {
        return 1;
      }

      for (const reg of me.ontology.labels) {
        if( reg.name === name ) {
          let visible;
          if (!Object.prototype.hasOwnProperty.call(reg, 'visible')) {
            visible = 1;
          } else {
            visible = (reg.visible === false ? 0 : 1);
          }

          return visible;
        }
      }

      // a name that is not a label of the label set (e.g. "Untitled 48",
      // from older versions): no label can hide it, so it is shown (2026-11-11)
      return 1;
    },

    /**
       * Create a new region, adding it to the ImageInfo structure and the current paper project
       * @param {object} arg An object containing the name, uid and path of the region
       * @param {number} imageNumber The number of the image section where the region will be created
       * @returns {object} Reference to the new region that was added
       */
    newRegion: function (arg, imageNumber) {
      if( me.debug>1 ) { console.log("> newRegion"); }
      const reg = {};

      if(arg.uid) {
        reg.uid = arg.uid;
      } else {
        reg.uid = me.regionUID();
      }

      if( arg.name ) {
        reg.name = arg.name;
      } else {
        reg.name = me.ontology.labels[me.currentLabelIndex].name;
      }

      const color = me.regionColor(reg.name);

      if( arg.path ) {
        const visible = me.isRegionShown(reg);
        reg.path = arg.path;
        reg.path.fillColor = arg.path.fillColor ?
          arg.path.fillColor
          :`rgba(${color.red},${color.green},${color.blue},${me.config.defaultFillAlpha})`;
        reg.path.opacity = visible ? 1 : 0;
        reg.path.selected = false;
        if (arg.name !== "textAnnotation") {
          reg.path.strokeWidth = arg.path.strokeWidth ? arg.path.strokeWidth : me.config.defaultStrokeWidth;
          reg.path.strokeColor = arg.path.strokeColor ? arg.path.strokeColor : me.config.defaultStrokeColor;
          reg.path.strokeScaling = false;
        } else {
          console.log("Text annotation", arg);
          reg.path.opacity = me.hiddenRegions.has(reg.uid) ? 0 : 1;
          reg.path.fillColor = arg.path.fillColor;
        }
      }

      if( typeof imageNumber === "undefined" ) {
        imageNumber = me.currentImage;
      }
      // push the new region to the Regions array
      me.ImageInfo[imageNumber].Regions.push(reg);
      me.regionsChanged();

      return reg;
    },

    /**
       * Remove region from current image. The image not directly removed, but marked for removal,
       * so that it can be removed from the database.
       * @param {object} reg The region to be removed
       * @param {number} imageNumber The number of the image where the region will be removed
       * @returns {void}
       */
    removeRegion: function (reg, imageNumber) {
      if( me.debug>1 ) { console.log("> removeRegion"); }

      if( typeof imageNumber === "undefined" ) {
        imageNumber = me.currentImage;
      }

      // mark for removal
      me.ImageInfo[imageNumber].RegionsToRemove.push(reg.uid);
      // remove from Regions array
      me.ImageInfo[imageNumber].Regions.splice(me.ImageInfo[imageNumber].Regions.indexOf(reg), 1);
      // remove from paths
      reg.path.remove();
      me.regionsChanged();
    },

    /**
       * @desc Find region by its name
       * @param {string} name Name of the region from the ontology list
       * @returns {object} The region
       */
    findRegionByName: function (name) {
      if( me.debug>1 ) { console.log("> findRegionByName"); }

      for( let i = 0; i < me.ImageInfo[me.currentImage].Regions.length; i += 1 ) {
        if( me.ImageInfo[me.currentImage].Regions[i].name === name ) {
          return me.ImageInfo[me.currentImage].Regions[i];
        }
      }
      console.log("WARNING: Region with name " + name + " not found");

      return null;
    },

    /**
       * @desc Interaction: mouse and tap: If on a computer, it will send click event; if on tablet, it will send touch event.
       * @param {object} event Event
       * @returns {void}
       */
    clickHandler: function (event) {
      if( me.debug>1 ) { console.log("> clickHandler"); }
      event.stopHandlers = !me.navEnabled;
    },

    /**
       * Place: OSD's event.position in whole px as layerX/Y was (offset in iPad full screen, 2026-11-15)
       * @param {object} event Event
       * @returns {void}
       */
    pressHandler: function (event) {
      if( me.debug>1 ) { console.log("> pressHandler"); }
      if( !me.navEnabled ) {
        event.stopHandlers = true;
        me.mouseDown(Math.floor(event.position.x), Math.floor(event.position.y));
      }
    },

    /**
       * @param {object} event Event
       * @returns {void}
       */
    releaseHandler: function (event) {
      if( me.debug>1 ) { console.log("> releaseHandler"); }

      if( !me.navEnabled ) {
        event.stopHandlers = true;
        me.mouseUp();
      }
    },

    /**
       * @param {object} event Event
       * @returns {void}
       */
    dragHandler: function (event) {
      if( me.debug > 1 ) { console.log("> dragHandler"); }

      if( !me.navEnabled ) {
        event.stopHandlers = true;
        me.mouseDrag(
          Math.floor(event.position.x),
          Math.floor(event.position.y),
          event.delta.x,
          event.delta.y);
      }
    },

    /**
       * @param {object} event Event
       * @returns {void}
       */
    dragEndHandler: function (event) {
      if( me.debug>1 ) { console.log("> dragEndHandler"); }

      if( !me.navEnabled ) {
        event.stopHandlers = true;
        me.mouseUp();
      }
    },


    /**
       * @param {object} ev Scroll event
       * @returns {void}
       */
    scrollHandler: function (ev) {
      if( me.debug>1 ) { console.log("> scrollHandler"); }

      if( me.tools[me.selectedTool]
            && me.tools[me.selectedTool].scrollHandler ) {
        me.tools[me.selectedTool].scrollHandler(ev);
      }
      paper.view.draw();
    },

    /**
       * @param {number} x X-coordinate for mouse down
       * @param {number} y Y-coordinate for mouse down
       * @returns {void}
       */
    mouseDown: function (x, y) {
      me.debugPrint("> mouseDown", 1);

      me.mouseUndo = me.getUndo();
      const point = paper.view.viewToProject(new paper.Point(x, y));

      me.handle = null;

      if( me.tools[me.selectedTool]
          && me.tools[me.selectedTool].mouseDown ) {
        me.tools[me.selectedTool].mouseDown(point);
      }
      paper.view.draw();
    },

    /**
       * @param {number} x X-coordinate where drag event started
       * @param {number} y Y-coordinate where drag event started
       * @param {number} dx Size of the drag step in the X axis
       * @param {number} dy Size of the drag step in the Y axis
       * @returns {void}
       */
    mouseDrag: function (x, y, dx, dy) {
      if( me.debug>2 ) { console.log("> mouseDrag"); }

      // transform screen coordinate into world coordinate
      const point = paper.view.viewToProject(new paper.Point(x, y));

      // transform screen delta into world delta
      const orig = paper.view.viewToProject(new paper.Point(0, 0));
      const dpoint = paper.view.viewToProject(new paper.Point(dx, dy));
      dpoint.x -= orig.x;
      dpoint.y -= orig.y;
      if( me.handle ) {
        me.handle.x += point.x-me.handle.point.x;
        me.handle.y += point.y-me.handle.point.y;
        me.handle.point = point;
        me.commitMouseUndo();
      } else if (me.tools[me.selectedTool]
          && me.tools[me.selectedTool].mouseDrag
      ) {
        me.tools[me.selectedTool].mouseDrag(point, dpoint);
      }
      me.syncRectangleLabels();
      paper.view.draw();
    },

    /**
       * @returns {void}
       */
    mouseUp: function () {
      if( me.debug>1 ) { console.log("> mouseUp"); }
      if(me.tools[me.selectedTool] && me.tools[me.selectedTool].mouseUp) {
        me.tools[me.selectedTool].mouseUp();
      }
      // a region drawn, selected or deselected on the canvas
      me.regionsChanged();
    },

    /**
       * @desc Simplify the region path
       * @returns {void}
       */
    simplify: function () {
      if( me.region !== null && !me.isRectangle(me.region) ) {
        if( me.debug>1 ) { console.log("> simplifying region path"); }

        const origSegments = me.region.path.segments.length;
        me.region.path.simplify();
        const finalSegments = me.region.path.segments.length;
        console.log( parseInt(finalSegments/origSegments*100, 10) + "% segments conserved" );
        paper.view.draw();
      }
    },

    /**
       * @desc Set picked color & alpha
       * @returns {void}
       */
    setRegionColor: function () {
      const reg = me.currentColorRegion;
      const hexColor = me.dom.querySelector('#fillColorPicker').value;
      const red = parseInt( hexColor.substring(1, 3), 16 );
      const green = parseInt( hexColor.substring(3, 5), 16 );
      const blue = parseInt( hexColor.substring(5, 7), 16 );

      reg.path.fillColor.red = red / 255;
      reg.path.fillColor.green = green / 255;
      reg.path.fillColor.blue = blue / 255;
      reg.path.fillColor.alpha = me.dom.querySelector('#alphaSlider').value / 100;

      // update region tag
      me.dom
        .querySelector(".region-tag#" + reg.uid + ">.region-color")
        .style['background-color'] =`rgba(${red},${green},${blue},0.67)`;

      // update stroke color
      const {selectedIndex} = me.dom.querySelector('#selectStrokeColor');
      reg.path.strokeColor = ["black", "white", "red", "green", "blue", "yellow"][selectedIndex];

      me.dom.querySelector('#colorSelector').style.display = 'none';
    },

    /**
       * @desc Update all values on the fly
       * @param {number} value The value assigned to the color picker
       * @returns {void}
       */
    onFillColorPicker: function (value) {
      me.dom.querySelector('#fillColorPicker').value = value;
      const reg = me.currentColorRegion;
      const hexColor = me.dom.querySelector('#fillColorPicker').value;
      const red = parseInt( hexColor.substring(1, 3), 16 );
      const green = parseInt( hexColor.substring(3, 5), 16);
      const blue = parseInt( hexColor.substring(5, 7), 16);
      reg.path.fillColor.red = red / 255;
      reg.path.fillColor.green = green / 255;
      reg.path.fillColor.blue = blue / 255;
      reg.path.fillColor.alpha = me.dom.querySelector('#alphaSlider').value / 100;
      paper.view.draw();
    },

    /**
       * @returns {void}
       */
    onSelectStrokeColor: function () {
      const reg = me.currentColorRegion;
      const {selectedIndex} = me.dom.querySelector('#selectStrokeColor');
      reg.path.strokeColor = ["black", "white", "red", "green", "blue", "yellow"][selectedIndex];
      paper.view.draw();
    },

    /**
       * @param {number} value The value assigned to alpha slider
       * @returns {void}
       */
    onAlphaSlider: function (value) {
      me.dom.querySelector('#alphaFill').value = value;
      const reg = me.currentColorRegion;
      reg.path.fillColor.alpha = me.dom.querySelector('#alphaSlider').value / 100;
      paper.view.draw();
    },

    /**
       * @param {number} value The value assigned to alpha input field
       * @returns {void}
       */
    onAlphaInput: function (value) {
      me.dom.querySelector('#alphaSlider').value = value;
      const reg = me.currentColorRegion;
      reg.path.fillColor.alpha = me.dom.querySelector('#alphaSlider').value / 100;
      paper.view.draw();
    },

    /**
       * @returns {void}
       */
    onStrokeWidthDec: function () {
      const reg = me.currentColorRegion;
      reg.path.strokeWidth = Math.max(me.region.path.strokeWidth - 1, 1);
      paper.view.draw();
    },

    /**
       * @returns {void}
       */
    onStrokeWidthInc: function () {
      const reg = me.currentColorRegion;
      reg.path.strokeWidth = Math.min(me.region.path.strokeWidth + 1, 10);
      paper.view.draw();
    },

    /*** UNDO ***/

    /**
       * @desc Command to actually perform an undo.
       * @returns {void}
       */
    cmdUndo: function () {
      if( me.UndoStack.length > 0 ) {
        const redoInfo = me.getUndo();
        const undoInfo = me.UndoStack.pop();
        me.applyUndo(undoInfo);
        me.RedoStack.push(redoInfo);
        paper.view.draw();
      }
    },

    /**
       * @desc Command to actually perform a redo.
       * @returns {void}
       */
    cmdRedo: function () {
      if( me.RedoStack.length > 0 ) {
        const undoInfo = me.getUndo();
        const redoInfo = me.RedoStack.pop();
        me.applyUndo(redoInfo);
        me.UndoStack.push(undoInfo);
        paper.view.draw();
      }
    },

    /**
       * @desc Return a complete copy of the current state as an undo object.
       * @returns {Object} The undo object
       */
    getUndo: function () {
      const undo = {
        imageNumber: me.currentImage,
        regions: [],
        drawingPolygonFlag: me.drawingPolygonFlag
      };
      const info = me.ImageInfo[me.currentImage].Regions;

      for( let i = 0; i < info.length; i += 1 ) {
        const el = {
          json: JSON.parse(info[i].path.exportJSON()),
          name: info[i].name,
          uid: info[i].uid,
          selected: info[i].path.selected,
          fullySelected: info[i].path.fullySelected
        };
        undo.regions.push(el);
      }

      return undo;
    },

    /**
       * @desc Save an undo object. This has the side-effect of initializing the redo stack.
       * @param {object} undoInfo The undo info object
       * @returns {void}
       */
    saveUndo: function (undoInfo) {
      me.UndoStack.push(undoInfo);
      me.RedoStack = [];
    },

    /**
       * @param {number} imageNumber The image number
       * @returns {void}
       */
    setImage: function (imageNumber) {
      if( me.debug>1 ) { console.log("> setImage"); }
      const index = me.imageOrder.indexOf(imageNumber);

      // update image slider
      me.updateSliderValue(index);

      //update url
      me.updateURL(index);

      me.loadImage(me.imageOrder[index]);
    },

    /**
       * @desc Restore the current state from an undo object.
       * @param {object} undo The undo object to apply
       * @returns {void}
       */
    applyUndo: function (undo) {
      // go to the image involved
      if( undo.imageNumber !== me.currentImage ) {
        me.setImage(undo.imageNumber);
      }

      // remove its current contents
      const {Regions: regions} = me.ImageInfo[undo.imageNumber];
      while( regions.length > 0 ) {
        me.removeRegion(regions[0], undo.imageNumber);
      }

      // add contents from the undo object
      me.region = null;
      for( let i = 0; i < undo.regions.length; i += 1 ) {
        const el = undo.regions[i];

        if (el.json[0] === 'Path' || el.json[0] === 'CompoundPath') {
          const path = me._pathFromJSON(el.json);
          // add to the correct project activeLayer, which may not be the current one
          paper.project.activeLayer.addChild(path);

          const reg = me.newRegion({
            name: el.name,
            uid: el.uid,
            path: path
          }, undo.imageNumber);

          // here order matters: if fully selected is set after selected, partially selected paths will be incorrect
          reg.path.fullySelected = el.fullySelected;
          reg.path.selected = el.selected;
          if( el.selected ) {
            if( me.region === null ) {
              me.region = reg;
            } else {
              console.log("WARNING: This should not happen. Are two regions selected?");
            }
          }
        }

        if (el.json[0] === "PointText") {
          const text = me._textFromJSON(el.json);
          paper.project.activeLayer.addChild(text);
          const reg = me.newRegion({
            name: "textAnnotation",
            uid: el.uid,
            path: text
          }, undo.imageNumber);
          reg.path.fullySelected = el.fullySelected;
          reg.path.selected = el.selected;
          if( el.selected ) {
            if( me.region === null ) {
              me.region = reg;
            } else {
              console.log("WARNING: This should not happen. Are two regions selected?");
            }
          }
        }
      }

      if(undo.callback && typeof undo.callback === 'function') {
        undo.callback();
      }

      /**
         * @todo This line produces an error when the undo object is undefined. However, the code seems to work fine without this line. Check what the line was supposed to do
         */
      // me.drawingPolygonFlag = me.undo.drawingPolygonFlag;
    },

    /**
       * @desc If we have actually made a change with a mouse operation, commit the undo information.
       * @returns {void}
       */
    commitMouseUndo: function () {
      if( me.mouseUndo !== null ) {
        me.saveUndo(me.mouseUndo);
        me.mouseUndo = null;
      }
    },

    /**
       * @param {string} prevTool Name of the previously selected tool
       * @returns {void}
       */
    backToPreviousTool: function (prevTool) {
      setTimeout(function() {
        me.selectedTool = prevTool;
        // me.selectTool();
      }, 500);
    },

    /**
       * @returns {void}
       */
    backToSelect: function () {
      setTimeout(function() {
        me.selectedTool = "select";
        // me.selectTool();
      }, 500);
    },

    /**
       * @desc This function deletes the currently selected object.
       * @returns {void}
       */
    cmdDeleteSelected: function () {
      const undoInfo = me.getUndo();
      for( const region of me.ImageInfo[me.currentImage].Regions ) {
        if( region.path.selected ) {
          me.removeRegion(region);
          me.saveUndo(undoInfo);
          paper.view.draw();
          break;
        }
      }
      me.region = null;
    },

    /**
       * @returns {void}
       */
    cmdPaste: function () {
      if( me.copyRegion !== null ) {
        const undoInfo = me.getUndo();
        me.saveUndo(undoInfo);
        if(me.debug) { console.log( "paste " + me.copyRegion.name ); }
        if( me.findRegionByName(me.copyRegion.name) ) {
          // me.copyRegion.name += " Copy";
        }

        const reg = JSON.parse(JSON.stringify(me.copyRegion));
        reg.path = me._pathFromJSON(JSON.parse(me.copyRegion.path));
        reg.path.fullySelected = true;

        // a rectangle annotation is pasted with its own colour
        if (!me.isRectangle(reg)) {
          const color = me.regionColor(reg.name);
          reg.path.fillColor = 'rgba(' + color.red + ',' + color.green + ',' + color.blue + ',0.5)';
        }

        const region = me.newRegion({
          name: me.copyRegion.name,
          uid: me.regionUID(),
          path: reg.path
        });

        Microdraw.region = region;
      }
      paper.view.draw();
    },

    /**
       * @returns {void}
       */
    cmdCopy: function () {
      if(me.debug>1) { console.log( "< copy " + me.copyRegion.name ); }
      if( me.region !== null ) {
        const json = me.region.path.exportJSON();
        me.copyRegion = JSON.parse(JSON.stringify(me.region));
        me.copyRegion.path = json;
      }
    },

    //  /**
    //    * @returns {void}
    //    */
    //   selectTool: function () {
    //     if( me.debug>1 ) { console.log("> selectTool"); }

    //     me.dom.querySelector("img.button1").classList.remove("selected");
    //     me.dom.querySelector("img.button1#" + me.selectedTool).classList.add("selected");
    // },

    clickTool: function (tool) {
      const prevTool = me.selectedTool;

      if( me.tools[prevTool] && me.tools[prevTool].onDeselect ) {
        me.tools[prevTool].onDeselect();
      }

      me.selectedTool = tool;
      // me.selectTool();

      if( me.tools[me.selectedTool] && me.tools[me.selectedTool].click ) {
        me.tools[me.selectedTool].click(prevTool);
      }
      // a tool may have changed a rectangle (flip)
      me.syncRectangleLabels();
    },

    /**
       * @returns {void}
       */
    toolSelection: function () {
      if( me.debug>1 ) { console.log("> toolSelection"); }
      const tool = this.id;
      me.clickTool(tool);
    },

    /*
      Annotation storage
      */

    /**
     * @function microdrawDBLoad
     * @desc Load SVG overlay from microdrawDB
     * @returns {Promise} A promise to return an array of paths of the current section.

    */
    microdrawDBLoad: function() {
      return new Promise((resolve, reject) => {
        if( Microdraw.debug ) {
          console.log("> microdrawDBLoad promise");
        }
        const query = {
          action : "load_last",
          source : Microdraw.source,
          slice: Microdraw.currentImage
        };
        if(typeof Microdraw.project !== 'undefined') {
          query.project = Microdraw.project;
        }
        jqGetJSON('/api?' + jqParam(query))
          .then(function (data) {
            Microdraw.annotationLoadingFlag = false;

            // data.forEach((d) => {
            //   const slice = d.fileID.match(/slice=(\d+)/);
            //   if (slice[1] !== Microdraw.currentImage) {
            //     console.log("> microdrawDBLoad: Received data does not correspond with the current section.");
            //     reject(new Error("Received data does not correspond with the current section"));
            //   }
            // });

            // // Because of asynchrony, the section that just loaded may not be the one that the user
            // // intended to get. If the section that was just loaded does not correspond to the current section,
            // // do not display this one and load the current section.
            // if( Microdraw.section !== Microdraw.currentImage ) {
            //   console.log("> microdrawDBLoad: Loaded section does not correspond with the current section.");
            //   Microdraw.microdrawDBLoad()
            //     .then(resolve)
            //     .catch(reject);

            // } else

            resolve(data);

            // if( Object.keys(data).length === 0 ) {
            //   Microdraw.ImageInfo[Microdraw.currentImage].Hash = Microdraw.hash(JSON.stringify(Microdraw.ImageInfo[Microdraw.currentImage].Regions)).toString(16);
            //   if( Microdraw.debug ) {
            //     console.log("< save.js microdrawDBLoad: returned data is an empty object");
            //   }
            //   resolve([]);
            // } else {
            //   resolve(data);
            // }
          })
          .catch(function({textStatus, errorThrown: err, status}) {
            Microdraw.annotationLoadingFlag = false;
            // 403: the visitor may not view this project's annotations (M3c):
            // nothing to show, not an error (2026-11-09; until then the
            // rejection was unhandled and showed as a page error)
            if (status === 403) {
              console.info("< microdrawDBLoad: no permission to view the annotations of this project");
              resolve([]);

              return;
            }
            console.log("< microdrawDBLoad resolve ERROR: " + textStatus + " " + err);
            reject(err);
          });
      });
    },

    /**
       * @returns {void}
       */
    save: function () {
      if( me.debug ) { console.log("> save"); }

      const obj = {};
      obj.Regions = [];
      for( let i = 0; i < me.ImageInfo[me.currentImage].Regions.length; i += 1 ) {
        const el = {};
        el.path = me.ImageInfo[me.currentImage].Regions[i].path.exportJSON();
        el.name = me.ImageInfo[me.currentImage].Regions[i].name;
        el.uid = me.ImageInfo[me.currentImage].Regions[i].uid;
        obj.Regions.push(el);
      }
      localStorage.Microdraw = JSON.stringify(obj);

      if( me.debug>1 ) {
        console.log("+ saved regions:", me.ImageInfo[me.currentImage].Regions.length);
      }
    },

    /**
       * @returns {void}
       */
    load: function () {
      if( me.debug>1 ) { console.log("> load"); }

      if( localStorage.Microdraw ) {
        console.log("Loading data from localStorage");
        const obj = JSON.parse(localStorage.Microdraw);
        for( let i = 0; i < obj.Regions.length; i += 1 ) {
          me.newRegion({
            name: obj.Regions[i].name,
            uid: obj.Regions[i].uid,
            path: me._pathFromJSON(obj.Regions[i].path)
          });
        }
        paper.view.draw();
      }
    },

    /***5
          Initialisation
      */

    /**
       * @param {number} imageNumber The image number
       * @returns {void}
       */
    loadImage: function (imageNumber) {
      if( me.debug>1 ) { console.log("> loadImage(" + imageNumber + ")"); }

      // when loading a new image, deselect any currently selected regions
      // n.b. this needs to be called before me.currentImage is set
      me.selectRegion(null);
      // a rectangle not yet added, or being edited, is of the slice being left
      if (me.tools.rectangleAnnotation) {
        me.tools.rectangleAnnotation.cancel();
      }

      // save previous image for some (later) cleanup
      me.prevImage = me.currentImage;

      // set current image to new image
      me.currentImage = imageNumber;

      // display slice number
      me.dom.querySelector("#slice-number").textContent = `Slice ${imageNumber}`;

      // the toolbar stays where it is: a page starts docked top left (M4g), a slice keeps it (2026-11-15)

      // open the image in the viewer
      me.viewerOpenImage(me.ImageInfo[me.currentImage]);

      // update layers if there's any
      me.tools.layers.updateAllLayers();
    },

    /**
       * @returns {void}
       */
    loadNextImage: function () {
      if( me.debug>1 ) { console.log("> loadNextImage"); }
      const index = me.imageOrder.indexOf(me.currentImage);
      const nextIndex = (index + 1) % me.imageOrder.length;

      // update image slider
      me.updateSliderValue(nextIndex);

      // update URL
      me.updateURL(nextIndex);

      me.loadImage(me.imageOrder[nextIndex]);
    },

    /**
       * @returns {void}
       */
    loadPreviousImage: function () {
      if(me.debug>1) { console.log("> loadPrevImage"); }
      const index = me.imageOrder.indexOf(me.currentImage);
      const previousIndex = ((index - 1 >= 0)? index - 1 : me.imageOrder.length - 1 );

      // update image slider
      me.updateSliderValue(previousIndex);

      // update URL
      me.updateURL(previousIndex);

      me.loadImage(me.imageOrder[previousIndex]);
    },


    /**
       * @returns {void}
       */
    resizeAnnotationOverlay: function () {
      if( me.debug>1 ) { console.log("> resizeAnnotationOverlay"); }

      // Called by the project page's resize handle and on window resize, which
      // can come before the viewer is set up (no overlay canvas yet) or before
      // it has opened its image (no source to transform from): then there is
      // nothing to resize, and opening the image sizes the overlay
      // (_drawRegionsInPaper). Before 2026-10-28 these calls threw.
      const container = me.dom && me.dom.querySelector("#paperjs-container");
      const overlay = container && container.querySelector("canvas.overlay");
      if (!overlay || !paper.view) { return; }
      const width = container.offsetWidth;
      const height = container.offsetHeight;
      overlay.offsetWidth = width;
      overlay.offsetHeight = height;
      paper.view.viewSize = [
        width,
        height
      ];
      if (me.viewer && me.viewer.source) {
        me.transform();
      }
      // the viewer changed size (window, full screen, the project page's resize
      // handle): keep a dragged toolbar inside it (M4f)
      me.clampToolbar();
    },

    // A region stored without uid (older data) takes its document's _id, so
    // that it keeps the same uid from one load to the next: the save matches
    // regions by uid (2026-10-29)
    _dbRegionUid: (doc) => {
      const {uid} = doc.annotation;

      return (typeof uid === 'undefined' || uid === null || uid === '') && doc._id ? String(doc._id) : uid;
    },

    /**
       * @desc A string that is the same for two lists of regions with the same
       * uids, names, paths and stored paint orders, whatever their order in
       * the list and the key order of their paths (as the server compares
       * regions, editorSave.js `canonical`). With the order (T002 3.5),
       * another user's reorder makes a live update.
       * @param {Array} regions Items {uid, name, path, order}, path as stored (parsed JSON)
       * @returns {string} The signature
       */
    regionsSignature: (regions) => {
      const canonical = (value) => {
        if (Array.isArray(value)) {
          return `[${value.map(canonical).join(',')}]`;
        }
        if (value && typeof value === 'object') {
          return `{${Object.keys(value).sort()
            .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
            .join(',')}}`;
        }

        return JSON.stringify(value);
      };

      const parsed = (path) => {
        try {
          return typeof path === 'string' ? JSON.parse(path) : path;
        } catch (err) {
          return path;
        }
      };

      return JSON.stringify(regions.map(({uid, name, path, order}) => canonical([uid, name, me.withoutDisplay(parsed(path)), order])).sort());
    },

    // the signature of the regions of a GET /api answer
    _dbSignature: (data) => me.regionsSignature(data.map((doc) => ({
      uid: me._dbRegionUid(doc),
      name: doc.annotation.name,
      path: doc.annotation.path,
      order: doc.order
    }))),

    /**
       * @desc The regions to save, each with `order`, its index in the paint
       * order (T002 3.5): the server stores it on the region's document.
       * @param {Array} regions Items {uid, name, path}, in paint order
       * @returns {Array} Items {uid, name, path, order}
       */
    withOrder: (regions) => regions.map((region, order) => ({...region, order})),

    /**
       * @desc The documents of a GET /api answer in paint order (T002 3.5):
       * first those without `order` (all of them before T002 3.5), newest
       * first, as the server's {project: 1, _id: -1} index gave them; then
       * the others by `order`, the older first for an equal order.
       * @param {Array} data The documents
       * @returns {Array} A sorted copy
       */
    sortByOrder: (data) => {
      const ordered = (doc) => typeof doc.order === "number" && Number.isFinite(doc.order);
      const id = (doc) => String(doc._id || "");
      const byId = (a, b) => (id(a) < id(b) ? -1 : Number(id(a) > id(b)));

      return [
        ...data.filter((doc) => !ordered(doc)).sort((a, b) => byId(b, a)),
        ...data.filter(ordered).sort((a, b) => (a.order - b.order) || byId(a, b))
      ];
    },

    _convertDBAnnotationsToRegions: (data) => {
      const regions = [];
      let path;
      for( let i = 0; i < data.length; i += 1 ) {
        const json = data[i].annotation.path;
        const [type] = json;
        const reg = {
          name: data[i].annotation.name,
          uid: me._dbRegionUid(data[i])
        };
        switch(type) {
        case 'Path': {
          path = me._pathFromJSON(json);
          path.remove();
          break;
        }
        case 'CompoundPath': {
          path = new paper.CompoundPath();
          path.importJSON(json);
          path.remove();
          break;
        }
        case 'PointText': {
          path = new paper.PointText();
          path.importJSON(json);
          path.remove();
          break;
        }
        default:
          // catch future path types
          path = me._pathFromJSON(json);
          path.remove();
        }
        reg.path = path;
        regions.push(reg);
      }

      return regions;
    },

    _addRegions: function (data) {
      let slice;
      const regions = me._convertDBAnnotationsToRegions(me.sortByOrder(data));

      if (data.length) {

        /** @todo: the 'slice' parameter in fileID is currently the display name,
        it should be the slice index. The regex was appropriately made to handle
        only numbers, which works when the slice index is used to make a default
        display name (see line ~2050). I'm patching it to recover the complete
        string.
        */
        const match = data[0].fileID.match(/slice=(.+)/);

        if (!match) {
          throw new Error("Annotation fileID does not have a slice number indicated");
        }

        ([, slice] = match);

        for(const region of regions) {
          // regions are added to the ImageInfo[slice];
          me.newRegion(region, slice);
        }
      } else {
        slice = Microdraw.currentImage;
      }

      // its Hash is set once drawn (_fetchSlice)
      return {regions, slice};
    },

    _addRegionsToCurrentImage: function(regions) {
      for(const region of regions) {
        // regions are added to the ImageInfo[currentImage];
        me.newRegion(region);
      }

      // if image has no hash, save one
      me.ImageInfo[me.currentImage].Hash = regions.Hash ? regions.Hash : me.sectionHash(me.ImageInfo[me.currentImage]);
    },

    _drawRegionsInPaper: function(regions) {
      for(const region of regions) {

        const {name} = region;
        let color;
        let visible;

        if (name === "textAnnotation") {
          const rgb = region.path.fillColor._components.map((v) => parseInt(255*v, 10));
          color = {
            red: rgb[0],
            green: rgb[1],
            blue: rgb[2]
          };
          region.path.fillColor = `rgba(${color.red},${color.green},${color.blue},1)`;
          visible = true;
        } else if (me.isRectangle(region)) {
          // its colour is its own, as stored
          visible = true;
        } else {
          color = me.regionColor(name);
          region.path.fillColor = `rgba(${color.red},${color.green},${color.blue},${me.config.defaultFillAlpha})`;
          visible = me._isRegionVisible(name);
        }
        region.path.opacity = (visible && !me.hiddenRegions.has(region.uid)) ? 1 : 0;

        paper.project.activeLayer.addChild(region.path);
      }
      me._resizePaperViewToMatchContainer();
      me.transform();
      paper.view.draw();
      me.regionsChanged();
    },

    _resizePaperViewToMatchContainer: () => {
      const width = me.dom.querySelector("#paperjs-container").offsetWidth;
      const height = me.dom.querySelector("#paperjs-container").offsetHeight;
      paper.view.viewSize = [
        width,
        height
      ];
      paper.settings.handleSize = 10;
      // me.updateRegionList();
      paper.view.draw();
    },

    _createCanvasAndAddToPaper: () => {
      const canvas = document.createElement("canvas");
      canvas.classList.add("overlay");
      canvas.id = me.currentImage;
      me.dom.querySelector("#paperjs-container").appendChild(canvas);

      // create project
      paper.setup(canvas);
    },

    /**
       * @returns {void}
       */
    initAnnotationOverlay: async () => {
      if( me.debug>1 ) { console.log("> initAnnotationOverlay"); }

      // do not start loading a new annotation if a previous one is still being loaded
      if(me.annotationLoadingFlag === true) {
        return;
      }

      // change current section index (for loading and saving)
      me.section = me.currentImage;
      me.fileID = `${me.source}`;

      paper.project.activeLayer.removeChildren();

      const slice = me.currentImage;
      const section = me.ImageInfo[slice];
      // a later visit of this slice replaces this one's fetch
      const token = {};
      section.loadToken = token;
      const loaded = typeof section.Hash !== "undefined";

      // live-update notices for this slice (step 3b)
      me.shownSlice = slice;
      me._joinLiveRoom(slice);

      // A slice with unsaved changes keeps its copy in memory. A slice
      // already loaded and unchanged is fetched again, so that it shows what
      // other users saved since (2026-10-29). (Regions without a Hash: not
      // loaded from the database, kept as before.)
      if (!me.config.useDatabase ||
          (loaded && me.sectionChanges(section) !== null) ||
          (!loaded && section.Regions.length > 0)) {
        me._drawRegionsInPaper(section.Regions);

        return;
      }

      // no flicker: the copy in memory stays on screen until the answer
      if (loaded) {
        me._drawRegionsInPaper(section.Regions);
      }

      await me._fetchSlice(slice, token);
    },

    /**
       * @desc Fetch the current slice and replace its regions with the answer,
       * unless the answer is no longer wanted. Used when a slice is shown
       * (step 2, 2026-10-29) and when another user saved it (step 3b).
       * @param {string} slice The current slice (a key of ImageInfo)
       * @param {object} token The slice's loadToken for this fetch
       * @param {boolean} live True for a refresh after a saved notice: an
       * answer equal to the regions last loaded or saved changes nothing (it
       * is the user's own save), so the slice keeps its undo steps.
       * @returns {Promise<void>} Resolves when the answer is handled
       */
    // eslint-disable-next-line max-statements
    _fetchSlice: async (slice, token, live = false) => {
      const section = me.ImageInfo[slice];
      const loaded = typeof section.Hash !== "undefined";
      // a notice from now on asks for another fetch, after this one
      section.liveStale = false;
      section.fetching = (section.fetching || 0) + 1;
      let data;
      try {
        data = await me.microdrawDBLoad();
        // the regions are coloured by their label
        await me.labelSetReady;
      } finally {
        section.fetching -= 1;
      }

      // A newer fetch of this slice is out (the user came back to it): it
      // handles what is on the server.
      if (section.loadToken !== token) {
        return;
      }
      // The user moved to another slice, or started editing this one while
      // the fetch was out (its hash is no longer the one it had when loaded
      // or saved, e.g. a region was drawn, moved or selected, or a polygon is
      // being drawn): keep the edit, drop the answer. The slice is fetched
      // again once clean (after the user's save) or at its next visit.
      if (slice !== me.currentImage || (loaded && (me.sectionChanges(section) !== null || me.drawingPolygonFlag))) {
        section.liveStale = true;

        return;
      }

      const signature = me._dbSignature(data);
      if (!(live && loaded && signature === section.serverSignature)) {
        if (loaded) {
          me._dropSliceRegions(slice);
        }

        const {regions, slice: added} = me._addRegions(data);
        me._drawRegionsInPaper(regions);
        // the baseline, as drawn: drawing sets the fill colours (a text's
        // [r, g, b] gets its alpha), so it is no change (2026-11-15)
        me.ImageInfo[added].Hash = me.sectionHash(me.ImageInfo[added]);
        section.serverSignature = signature;

        // the regions as on the server; annotations kept in this browser (H3a)
        /* global UnsavedStash */
        UnsavedStash.snapshot(me, slice);
        UnsavedStash.offerImport(me, slice);
        if (live) {
          me._showLiveStatus("Updated: saved by another user");
        }
      }

      // a notice that came during this fetch
      me.liveRefresh();
    },

    /*
        Live updates (simultaneous editing step 3b): the viewer joins the
        WebSocket room of the slice it shows (microdraw-ws.js); after another
        user saves that slice, the server sends {type: 'saved', project,
        source, slice} and the slice is fetched again, with the rules of a
        visit: unsaved changes win.
    */

    _joinLiveRoom: (slice) => {
      // no project, no join
      if (!me.config.useDatabase || !me.project || !window.MicrodrawWS) {
        return;
      }
      window.MicrodrawWS.joinSlice({ project: me.project, source: me.source, slice });
    },

    /**
       * @desc A saved notice. Only the slice on screen is fetched again; a
       * notice for another slice, image or project is ignored (that slice is
       * fetched when it is shown).
       * @param {object} notice {project, source, slice} of the saved slice
       * @returns {void}
       */
    liveSaved: (notice) => {
      if (!me.project || notice.project !== me.project || notice.source !== me.source ||
          notice.slice !== me.currentImage || notice.slice !== me.shownSlice) {
        return;
      }
      me.ImageInfo[notice.slice].liveStale = true;
      me.liveRefresh();
    },

    /**
       * @desc Fetch the slice on screen if a notice marked it stale and it is
       * clean: loaded, no unsaved changes, no polygon being drawn, no fetch
       * and no save of it out. Otherwise it stays stale, and this runs again
       * when the fetch or the save ends. One fetch at a time.
       * @returns {void}
       */
    liveRefresh: () => {
      const slice = me.currentImage;
      const section = me.ImageInfo[slice];
      if (!section || !section.liveStale || slice !== me.shownSlice) {
        return;
      }
      if (typeof section.Hash === "undefined" || section.fetching > 0 || section.savesPending > 0 ||
          me.drawingPolygonFlag || me.sectionChanges(section) !== null) {
        return;
      }
      const token = {};
      section.loadToken = token;
      me._fetchSlice(slice, token, true).catch((err) => {
        console.warn("< liveRefresh: cannot fetch the slice", err);
      });
    },

    // a short status, as text, that fades out
    _showLiveStatus: (text) => {
      const el = me.dom.querySelector("#liveStatus");
      if (!el) {
        return;
      }
      el.textContent = text;
      el.classList.add("shown");
      clearTimeout(me._liveStatusTimer);
      me._liveStatusTimer = setTimeout(() => el.classList.remove("shown"), 3000);
    },

    /**
       * @desc Before a fresh fetch replaces a slice's regions: remove them, and
       * the slice's undo and redo steps. An undo step restores a copy of the
       * whole slice from before the fetch: applying it would mark another
       * user's newer regions for removal, and the next save would remove them
       * on the server (2026-10-29).
       * @param {string} slice Slice name (a key of ImageInfo)
       * @returns {void}
       */
    _dropSliceRegions: function (slice) {
      const section = me.ImageInfo[slice];
      for (const reg of section.Regions) {
        reg.path.remove();
      }
      section.Regions = [];
      section.RegionsToRemove = [];
      me.regionsChanged();

      const otherSlice = (undo) => undo.imageNumber !== slice;
      me.UndoStack = me.UndoStack.filter(otherSlice);
      me.RedoStack = me.RedoStack.filter(otherSlice);
      if (me.mouseUndo && me.mouseUndo.imageNumber === slice) {
        me.mouseUndo = null;
      }
    },

    /**
       * @returns {void}
       */
    transform: function () {
      const z = me.viewer.viewport.viewportToImageZoom(me.viewer.viewport.getZoom(true));
      const sw = me.viewer.source.width;
      const bounds = me.viewer.viewport.getBounds(true);
      const [x, y, w, h] = [
        me.magicV * bounds.x,
        me.magicV * bounds.y,
        me.magicV * bounds.width,
        me.magicV * bounds.height
      ];
      paper.view.setCenter(x + (w/2), y + (h/2));
      paper.view.zoom = (sw * z) / me.magicV;
      me.syncRectangleLabels();
    },

    /**
       * @returns {Object} Returns an object containing URL parametres
       */
    deparam: function () {
      if( me.debug>1 ) { console.log("> deparam"); }

      const result = {};
      const search = location.search.substring(1);
      for (const pair of search ? search.split("&") : []) {
        // values may contain "=" (e.g. urls in the layers parameter)
        const eq = pair.indexOf("=");
        const key = eq < 0 ? pair : pair.slice(0, eq);
        result[decodeURIComponent(key)] = eq < 0 ? "" : decodeURIComponent(pair.slice(eq + 1));
      }
      if( me.debug>1 ) {
        console.log("url parametres:", result);
      }

      return result;
    },

    handleImageOpened: (e) => {
      const {source} = me.ImageInfo[me.currentImage];
      if (source !== e.source) { return; }

      let {x, y, rotation} = me.ImageInfo[me.currentImage];

      x = x || 0;
      y = y || 0;
      rotation = rotation || 0;

      if (x || y) {
        me.viewer.world.getItemAt(0).setPosition({x, y}, "immediately");
      }

      if (rotation) {
        me.viewer.world.getItemAt(0).setRotation(rotation, "immediately");
      }
    },
    viewerOpenImage: (image) => {
      // CZI service tiles are slow: those over the limit wait in OSD, not in the browser using up their timeout
      me.viewer.imageLoader.jobLimit = PageHelpers.isSlideServiceAddress(image.source) ? 6 : 0;
      me.viewer.open(image.source);
    },

    /**
       * @returns {void} Returns a promise that is fulfilled when the user is loged in
       */
    loginChanged: function () {
      if( me.debug ) { console.log("> loginChanged"); }

      // updateUser();

      /** @todo Maybe log to db?? */

      // remove all annotations and paper projects from old user
      paper.project.activeLayer.removeChildren();

      // load new users data
      me.viewerOpenImage(me.ImageInfo[me.currentImage]);
    },

    /**
       * @returns {void}
       */
    initShortCutHandler: function () {
      window.addEventListener("keydown", (e) => {
        if (e.isComposing || e.keyCode === 229) { return; }
        // no shortcut in a text entry, the key keeps its effect (copy of isTextEntry, app/views/scripts/src/project-page.js)
        const [el] = e.composedPath();
        if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) { return; }
        const key = [];
        if( e.ctrlKey ) { key.push("^"); }
        if( e.altKey ) { key.push("alt"); }
        if( e.shiftKey ) { key.push("shift"); }
        if( e.metaKey ) { key.push("cmd"); }
        key.push(String.fromCharCode(e.keyCode));
        const code = key.join(" ");
        if( me.shortCuts[code] ) {
          const shortcut = me.shortCuts[code];
          shortcut();
          e.stopPropagation();
        }
      });
    },

    /**
       * @param {string} theKey Key used for the shortcut
       * @param {function} callback Function called for the specific key shortcut
       * @returns {void}
       */
    shortCutHandler: function (theKey, callback) {
      let key = me.isMac?theKey.mac:theKey.pc;
      const arr = key.split(" ");
      for( let i = 0; i < arr.length; i += 1 ) {
        if( arr[i].charAt(0) === "#" ) {
          arr[i] = String.fromCharCode(parseInt(arr[i].substring(1), 10));
        } else
        if( arr[i].length === 1 ) {
          arr[i] = arr[i].toUpperCase();
        }
      }
      key = arr.join(" ");
      me.shortCuts[key] = callback;
    },

    /**
       * @desc Initialises a slider to change between sections
       * @param {number} minVal Minimum value
       * @param {number} maxVal Maximum value
       * @param {number} step Increase from one slider position to the next
       * @param {number} defaultValue Value at which the slider is initialised
       * @returns {void}
       */
    initSlider: function (minVal, maxVal, step, defaultValue) {
      if( me.debug>1 ) { console.log("> initSlider promise"); }
      const slider = me.dom.querySelector("#slice");
      if( slider ) { // only if slider could be found
        slider.dataset.min = minVal;
        slider.dataset.max = maxVal - 1;
        slider.dataset.step = step;
        slider.dataset.val = defaultValue;

        me.updateSliderDisplay();

        // slider.on("change", function() {
        //     me.sliderOnChange(this.value);
        // });

        // Input event can only be used when not using database, otherwise the annotations will be loaded several times
        /** @todo Fix the issue with the annotations for real */

        // if (me.config.useDatabase === false) {
        //     slider.on("input", function () {
        //         me.sliderOnChange(this.value);
        //     });
        // }
      }
    },

    /**
       * @desc Called when the slider value is changed to load a new section
       * @param {number} newImageNumber Index of the image selected using the slider
       * @returns {void}
       */
    sliderOnChange: function (newImageNumber) {
      if( me.debug>1 ) { console.log("> sliderOnChange promise"); }
      const imageNumber = me.imageOrder[newImageNumber];
      me.loadImage(imageNumber);
      me.updateURL(imageNumber);
    },

    /**
       * @desc Used to update the slider value if the section was changed by another control
       * @param {number} newIndex section number to which the slider will be set
       * @returns {void}
       */
    updateSliderValue: function (newIndex) {
      if( me.debug>1 ) { console.log("> updateSliderValue promise"); }
      const slider = me.dom.querySelector("#slice");
      if( slider ) { // only if slider could be found
        slider.dataset.val = newIndex;
        me.updateSliderDisplay();
      }
    },

    updateSliderDisplay: () => {
      let {val, max} = me.dom.querySelector("#slice").dataset;
      const thumb = me.dom.querySelector("#slice .mui-thumb");
      val = Number(val);
      max = Number(max);
      thumb.style.left = (val*100/max) + "%";
    },

    /**
       * Searches for the given section-number.
       * If the number could be found its index will be returned. Otherwise -1
       * @param {String} numberStr Section number
       * @returns {void}
       */
    findSectionNumber: function (numberStr) {
      const number = parseInt(numberStr, 10); // number = NaN if cast to int failed!
      if( !isNaN(number) ) {
        for( let i = 0; i < me.imageOrder.length; i += 1 ) {
          const sectionNumber = parseInt(me.imageOrder[i], 10);
          // Compare the int values because the string values might be different (e.g. "0001" != "1")
          if( number === sectionNumber ) {
            return i;
          }
        }
      }

      return -1;
    },

    /**
       * @param {object} event Event produced by the enter key
       * @returns {void}
       */
    sectionNameOnEnter: function (event) {
      if( me.debug>1 ) { console.log("> sectionNameOnEnter promise"); }
      if( event.keyCode === 13 ) { // enter key
        const sectionNumber = this.value;
        const index = me.findSectionNumber(sectionNumber);
        if( index > -1 ) { // if section number exists
          me.updateSliderValue(index);
          me.loadImage(me.imageOrder[index]);
          me.updateURL(index);
        }
      }
      event.stopPropagation(); // prevent the default action (scroll / move caret)
    },

    /**
       * @desc Used to update the URL with the slice value if the section was changed by another control
       * @param {number} newIndex section number to which the URL will be set
       * @returns {void}
       */
    updateURL : function (newIndex) {
      if( me.debug>1 ) { console.log('> updateURL'); }
      const urlParams = new URLSearchParams(window.location.search);
      urlParams.set('slice', newIndex);
      const newURL = [
        window.location.protocol,
        '//',
        window.location.host,
        window.location.pathname,
        '?',
        urlParams.toString()
      ].join('');
      const stateObj = {
        oldURL: newURL
      };
      history.pushState(stateObj, "", newURL);
    },

    /**
       * @desc Used to update the URL with the slice value if none is given by user
       * @param {number} newIndex section number to which the URL will be set
       * @returns {void}
       */
    addSliceToURL : function (newIndex) {
      if( me.debug>1 ) { console.log('> addSliceToURL'); }
      const urlParams = new URLSearchParams(window.location.search);
      urlParams.set('slice', newIndex);
      const newURL = [
        window.location.protocol,
        '//',
        window.location.host,
        window.location.pathname,
        '?',
        urlParams.toString()
      ].join('');
      const stateObj = {
        oldURL: newURL
      };
      history.pushState(stateObj, "", newURL);
    },

    /**
       * @desc Load source json (from server)
       * @returns {promise} returns a promise, resolving as a microdraw compatible object
       */
    loadSourceJson : function () {
      if( me.debug ) { console.log('> loadSourceJson'); }

      return new Promise((resolve, reject) => {
        // an OME-Zarr store is a folder: there is no description to fetch
        if (PageHelpers.isZarrURL(me.params.source)) {
          resolve({ tileSources: [{ type: 'ome-zarr', url: me.params.source }] });

          return;
        }

        // a CZI or TIFF file is read by the CZI service: never fetched here, nor by /getJson
        if (PageHelpers.isSlideURL(me.params.source)) {
          PageHelpers.fetchDataset(me.params.source).then(resolve, reject);

          return;
        }

        const directFetch = new Promise((rs, rj) => {
          // determine if request will be blocked by CORS policy
          if ((new URL(me.params.source)).origin !== window.origin) {
            rj(new Error('request origin does not match page origin'));
          }
          // decide between json (local) and jsonp (cross-origin)
          let ext = me.params.source.split(".");
          ext = ext[ext.length - 1];
          if( ext === "jsonp" ) {
            if( me.debug ) { console.log("Reading cross-origin jsonp file"); }
            jqGetJSONP(me.params.source)
              .then(rs, rj);
          } else
          if( ext === "json" ) {
            if( me.debug ) { console.log("Reading local json file"); }
            jqGetJSON(me.params.source, { 'Content-Type': 'application/json' })
              .then(rs, rj);
          } else {
            // a JSON list, or one DeepZoom image
            fetch(me.params.source)
              .then((data) => data.text())
              .then((text) => PageHelpers.parseDataset(text, me.params.source))
              .then((json) => {
                rs(json);
              })
              .catch((e) => rj(e));
          }
        });

        directFetch
          .then( function (json) {
            resolve(json);
          })
          .catch( (err) => {
            console.warn('> loadSourceJson : direct fetching of source failed ... ', err, 'attempting to fetch via microdraw server');

            fetch('/getJson?source=' + encodeURIComponent(me.params.source))
              .then((data) => data.json())
              .then((json) => {
                resolve(json);
              })
              .catch( (err2) => {
                reject(err2);
              });
          });
      });
    },

    /**
       * @desc Load general microdraw configuration
       * @returns {Promise<void[]>} returns a promise that resolves when the configuration is loaded
       */
    loadConfiguration: async () => {
      await Promise.all([
        me.loadScript("/lib/paper-full-0.12.15.min.js"),
        me.loadScript("/lib/openseadragon/openseadragon.js"),
        me.loadScript("/lib/hippy-hippo/hippy-hippo-umd.js"), // vendored: hippy-hippo@0.0.1
        // the chat helpers (chatLog, chatInput and textArea, nwl-components 3.8.0) before
        // microdraw-ws.js, whose WebSocket may open, and use them, as soon as it runs
        me.loadScript("/lib/nwl-components/chat/nwl-components-chat.umd.js")
          .then(() => me.loadScript("/js/microdraw-ws.js")),
        me.loadScript("/js/unsaved-stash.js"),
        me.loadScript("/js/text-input-memory.js"),
        me.loadScript("/js/regions-list.js"),
        me.loadScript("/js/rectangle-labels.js"),
        // floatingPanel() for the labels and layers panels (nwl-components 3.2.0)
        me.loadScript("/lib/nwl-components/panel/nwl-components-panel.umd.js")
      ]);

      await me.loadScript("/lib/openseadragon-viewerinputhook.min.js");

      await Promise.all([
        me.loadScript("/lib/OpenSeadragonScalebar/openseadragon-scalebar.js"),
        me.loadScript("/lib/openseadragon-screenshot/openseadragonScreenshot-v0.0.1.js"), // vendored: Openseadragon-screenshot@v0.0.1
        me.loadScript("/lib/FileSaver.js/FileSaver.min.js"),
        me.loadScript("/js/neurolex-ontology.js"),
        me.loadScript("/js/mui.js"), // jQuery-free port of muijs@v0.1.3 (M4b)
        me.loadScript("/lib/codeflask/codeflask.min.js"), // vendored: codeflask@1.4.1
        me.loadScript("/lib/consolita/consolita.js"), // vendored: consolita.js@0.2.1
        /* global Consolita */

        me.loadScript('/js/tools/fullscreen.js'),
        me.loadScript('/js/tools/home.js'),
        me.loadScript('/js/tools/navigate.js'),
        me.loadScript('/js/tools/zoomIn.js'),
        me.loadScript('/js/tools/zoomOut.js'),
        me.loadScript('/js/tools/previous.js'),
        me.loadScript('/js/tools/next.js'),
        me.loadScript('/js/tools/closeMenu.js'),
        me.loadScript('/js/tools/openMenu.js')
      ]);

      /* global ToolFullscreen */
      /* global ToolHome */
      /* global ToolNavigate */
      /* global ToolZoomIn */
      /* global ToolZoomOut */
      /* global ToolPrevious */
      /* global ToolNext */
      /* global ToolCloseMenu */
      /* global ToolOpenMenu */

      Object.assign(me.tools, ToolFullscreen);
      Object.assign(me.tools, ToolHome);
      Object.assign(me.tools, ToolNavigate);
      Object.assign(me.tools, ToolZoomIn);
      Object.assign(me.tools, ToolZoomOut);
      Object.assign(me.tools, ToolPrevious);
      Object.assign(me.tools, ToolNext);
      Object.assign(me.tools, ToolCloseMenu);
      Object.assign(me.tools, ToolOpenMenu);

      // load configuration file, then load the tools accordingly
      const r = await fetch("/js/configuration.json");
      const data = await r.json();
      me.config = data;

      // tools loaded dynamically, based on user configuration, server configuration etc.
      data.presets.default.map( async (item) => {
        // load script + extend me.tools
        await me.loadScript(item.scriptPath);

        // there maybe multiple exported variables
        item.exportedVar.forEach( (variable) => {

          /** @todo use ES 6 for proper module import. eval should be avoided when possible */
          // jQuery's extend(a, b) was shallow: same as Object.assign for these plain tool objects
          Object.assign(me.tools, this[variable]);
        });
      });
    },

    /**
       * @desc Loads a script (page-helpers.js, loaded by the page before microdraw.js)
       * @param {string} path Path to script, either a local path or a url
       * @returns {promise} A promise fulfilled when the script is loaded
       */
    loadScript: (path) => PageHelpers.loadScript(path),

    /**
       * @desc Changes the way in which the toolbar is displayed
       * @param {string} display Position where the toolbar is displayed
       * @returns {void}
       */
    changeToolbarDisplay: function (display) {
      switch(display) {
      case "minimize":
        me.dom.querySelector("#tools-maximized").style.display = "none";
        me.dom.querySelector("#tools-minimized").style.display = "block";
        break;
      case "maximize":
        me.dom.querySelector("#tools-maximized").style.display = "block";
        me.dom.querySelector("#tools-minimized").style.display = "none";
        break;
      case "left":
      case "right":
        me.dom.querySelector("body").setAttribute("data-toolbarDisplay", display);
        me.clearFreeToolbar();
        break;
      }
    },

    /**
     * @desc Whether the viewer is in full screen (set by the fullscreen tool)
     * @returns {boolean} True in full screen
     */
    isFullscreen: () => me.dom.querySelector("body").hasAttribute("data-fullscreen"),

    /**
     * @desc Removes the position a drag gave the toolbar, so that its side's CSS places it again
     * @returns {void}
     */
    clearFreeToolbar: () => {
      const panel = me.dom.querySelector("#menuBar");
      ["position", "left", "top", "right"].forEach((prop) => { panel.style[prop] = ""; });
    },

    /**
     * @desc Puts the toolbar "free" at (left, top) px from the viewer's (#microdrawView) top
     * left corner, kept inside the viewer: at its top when it is taller than the viewer
     * @param {number} left Left, in px
     * @param {number} top Top, in px
     * @returns {object} The position used, {left, top}
     */
    placeToolbar: (left, top) => {
      const panel = me.dom.querySelector("#menuBar");
      const view = me.dom.querySelector("#microdrawView");
      const maxLeft = Math.max(0, view.clientWidth - panel.offsetWidth);
      const maxTop = Math.max(0, view.clientHeight - panel.offsetHeight);
      const pos = {
        left: Math.min(Math.max(0, left), maxLeft),
        top: Math.min(Math.max(0, top), maxTop)
      };
      panel.style.position = "absolute";
      panel.style.left = pos.left + "px";
      panel.style.top = pos.top + "px";
      panel.style.right = "auto";
      me.dom.querySelector("body").setAttribute("data-toolbarDisplay", "free");

      return pos;
    },

    /**
     * @desc Keeps a free toolbar inside the viewer, after the viewer changed size
     * (window resize, entering or leaving full screen)
     * @returns {void}
     */
    clampToolbar: () => {
      if (me.dom.querySelector("body").getAttribute("data-toolbarDisplay") !== "free") { return; }
      const panel = me.dom.querySelector("#menuBar");
      me.placeToolbar(parseFloat(panel.style.left) || 0, parseFloat(panel.style.top) || 0);
    },

    /**
     * @desc Puts the toolbar back at the viewer's top left corner, docked left (as on page
     * load; M4g, D37). No longer called on a slice change (maintainer, 2026-11-15)
     * @returns {void}
     */
    resetToolbarPosition: () => {
      me.changeToolbarDisplay("left");
    },

    /**
     * @desc A floating panel follows a mouse, pen or finger drag of its header
     * (not of its close button), its header kept inside the window. It stays
     * where it is put, also when closed and opened again, until the page is left.
     * @param {HTMLElement} panel A .nwl-panel, centred by a transform at rest
     * @returns {void}
     */
    initPanelDrag: (panel) => {
      const header = panel.querySelector(".nwl-panel-header");
      // centred until first pressed, then pinned by its top-left corner (nwl-components)
      window.nwlComponentsPanel.floatingPanel(panel);
      let grab = null; // where the pointer holds the panel, from its top-left corner
      const clamp = (value, max) => Math.min(Math.max(value, 0), Math.max(max, 0));
      const end = () => { grab = null; };
      header.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || e.target.closest(".button")) { return; }
        e.preventDefault();
        const {left, top} = panel.getBoundingClientRect();
        grab = {x: e.clientX - left, y: e.clientY - top};
        header.setPointerCapture(e.pointerId);
      });
      header.addEventListener("pointermove", (e) => {
        if (!grab) { return; }
        const {clientWidth, clientHeight} = document.documentElement;
        panel.style.left = `${clamp(e.clientX - grab.x, clientWidth - panel.offsetWidth)}px`;
        panel.style.top = `${clamp(e.clientY - grab.y, clientHeight - header.offsetHeight)}px`;
      });
      header.addEventListener("pointerup", end);
      header.addEventListener("pointercancel", end);
    },

    /**
     * @desc The toolbar (#menuBar) follows a mouse or finger drag that starts on its header's
     * middle cell (#toolsDragHandle), in normal view and in full screen (M4e; always since M4f,
     * D36). It becomes "free", kept inside the viewer, until a dock button, a new image or a page
     * load puts it back docked (M4g, D37: the position is not remembered).
     * @returns {void}
     */
    initToolsDrag: () => {
      const handle = me.dom.querySelector("#toolsDragHandle");
      const panel = me.dom.querySelector("#menuBar");
      if (!handle || !panel) { return; }
      let startLeft, startTop, startX, startY;
      const start = (x, y) => {
        startX = x;
        startY = y;
        // offsetLeft/Top: from the viewer (#microdrawView, the toolbar's offsetParent)
        const pos = me.placeToolbar(panel.offsetLeft, panel.offsetTop);
        startLeft = pos.left;
        startTop = pos.top;
      };
      const move = (x, y) => {
        me.placeToolbar(startLeft + x - startX, startTop + y - startY);
      };

      handle.addEventListener("mousedown", (e) => {
        e.preventDefault();
        handle.classList.add("dragging");
        start(e.clientX, e.clientY);
        const onMouseMove = (ev) => { move(ev.clientX, ev.clientY); };
        const onMouseUp = () => {
          handle.classList.remove("dragging");
          document.removeEventListener("mousemove", onMouseMove);
          document.removeEventListener("mouseup", onMouseUp);
        };
        document.addEventListener("mousemove", onMouseMove);
        document.addEventListener("mouseup", onMouseUp);
      });

      handle.addEventListener("touchstart", (e) => {
        e.preventDefault(); // no page scroll, no mouse events
        start(e.touches[0].clientX, e.touches[0].clientY);
        const onTouchMove = (ev) => {
          ev.preventDefault();
          move(ev.touches[0].clientX, ev.touches[0].clientY);
        };
        const onTouchEnd = () => {
          document.removeEventListener("touchmove", onTouchMove);
          document.removeEventListener("touchend", onTouchEnd);
        };
        document.addEventListener("touchmove", onTouchMove, {passive: false});
        document.addEventListener("touchend", onTouchEnd);
      }, {passive: false});

      // Re-clamped by resizeAnnotationOverlay, on window resize and full screen.
      // M4f (42e9bb8) remembered the position in localStorage; M4g dropped that
      // (D37). Forget what M4f may have left in this browser. This cleanup can
      // be removed once those browsers have visited again (e.g. in 2027).
      try {
        window.localStorage.removeItem("microdraw.toolbarPosition");
      } catch (e) {
        // no storage: nothing to forget
      }
    },

    /**
     * @desc The chat/script area: its Chat/Script switch and the strip at its bottom
     * (#textInputResize) that resizes it, with the mouse or a finger, at least 100 px
     * (nwl-components/chat's textArea). Set by initTextInputResize.
     */
    textArea: null,

    /**
     * @desc Set up the chat/script area (#textInputBlock): nwl-components/chat's textArea
     * makes #textInputResize resize it, and switches it between the chat and the script
     * @returns {void}
     */
    initTextInputResize: () => {
      const d = me.dom;
      const block = d.querySelector("#textInputBlock");
      if (!block) { return; }
      me.textArea = window.nwlComponentsChat.textArea({
        block,
        chat: d.getElementById("logChat"),
        script: d.getElementById("logScript"),
        handle: d.querySelector("#textInputResize")
      });
    },

    /**
       * @desc Show the chat or the script, or hide the area, and remember the choice
       * @param {string} mode One from Chat or Script; anything else hides the area
       * @returns {void}
       */
    toggleTextInput: function (mode) {
      if (me.textArea) { me.textArea.show(mode); }
      window.TextInputMemory.save(mode);
    },

    /**
       * @returns {void}
       */
    initMicrodraw: async () => {
      if( me.debug>1 ) { console.log("> initMicrodraw promise"); }

      // Enable click on toolbar buttons
      Array.prototype.forEach.call(me.dom.querySelectorAll('#buttonsBlock .mui.push'), (el) => {
        el.addEventListener('click', me.toolSelection);
      });
      MUI.toggle(me.dom.querySelector("#fullscreen"), () => { me.clickTool("fullscreen"); });
      MUI.push(me.dom.querySelector("#sliderBlock #previous"), () => { me.clickTool("previous"); });
      MUI.push(me.dom.querySelector("#sliderBlock #next"), () => { me.clickTool("next"); });
      MUI.slider(me.dom.querySelector("#sliderBlock #slice"), (x, ev) => {
        const newImageNumber = Math.round((me.imageOrder.length-1)*x/100);
        if(ev.type === "mouseup" || ev.type === "touchend") {
          me.sliderOnChange(newImageNumber);
        } else {
          const imageNumber = me.imageOrder[newImageNumber];
          me.dom.querySelector("#slice-number").textContent = `Slice ${imageNumber}`;
        }
      });
      MUI.chose(me.dom.querySelector("#clickTool.mui-chose"), (title) => {
        const el = me.dom.querySelector(`[title="${title}"]`);
        const tool = el.id;
        me.clickTool(tool);
      });

      // set annotation loading flag to false
      me.annotationLoadingFlag = false;

      // Initialize the control key handler and set shortcuts
      me.initShortCutHandler();
      me.shortCutHandler({pc:'^ z', mac:'cmd z'}, me.cmdUndo);
      me.shortCutHandler({pc:'^ shift z', mac:'shift cmd z'}, me.cmdRedo);
      if( me.config.drawingEnabled ) {
        me.shortCutHandler({pc:'^ x', mac:'cmd x'}, function () {
          console.log("cut!");
        });
        me.shortCutHandler({pc:'^ v', mac:'cmd v'}, me.cmdPaste);
        me.shortCutHandler({pc:'^ a', mac:'cmd a'}, function () {
          console.log("select all!");
        });
        me.shortCutHandler({pc:'^ c', mac:'cmd c'}, me.cmdCopy);
        me.shortCutHandler({pc:'#46', mac:'#8'}, me.cmdDeleteSelected); // delete key
      }
      me.shortCutHandler({pc:'#37', mac:'#37'}, me.loadPreviousImage); // left-arrow key
      me.shortCutHandler({pc:'#39', mac:'#39'}, me.loadNextImage); // right-arrow key

      // Configure currently selected tool
      me.selectedTool = "navigate";

      document.body.dataset.toolbardisplay = "left";
      me.dom.querySelector("#tools-minimized").style.display = "none";
      me.dom.querySelector("#tools-minimized").addEventListener("click", () => { me.changeToolbarDisplay("maximize"); });
      MUI.push(me.dom.querySelector(".push#display-minimize"), () => { me.changeToolbarDisplay("minimize"); });
      MUI.push(me.dom.querySelector(".push#display-left"), () => { me.changeToolbarDisplay("left"); });
      MUI.push(me.dom.querySelector(".push#display-right"), () => { me.changeToolbarDisplay("right"); });

      MUI.chose3state(me.dom.querySelector("#text.mui-chose"), me.toggleTextInput);
      me.initToolsDrag();
      me.dom.querySelectorAll("#text-annotation-panel, #rectangle-annotation-panel").forEach(me.initPanelDrag);
      me.initTextInputResize();

      Consolita.init(me.dom.querySelector("#logScript"), me.dom);
      window.TextInputMemory.restore(me.dom);

      window.addEventListener("resize", function() {
        me.resizeAnnotationOverlay();
      });

      // Show the label set's current label once it is loaded (init starts
      // loading it, before the slices)
      await me.labelSetReady;
      if (me.ontology) {
        me.updateLabelDisplay();
      }
    },

    /** What the viewer asks for what depends on where it runs: init's second
     * argument, or the web's (web-host.js, which describes it) */
    host: null,

    /** Resolves once loadLabelSet is done: the regions of a slice are coloured
     * by their label, so a slice's regions wait for it (_fetchSlice). */
    labelSetReady: Promise.resolve(),

    /** Load the host's label set into me.ontology. Never rejects.
     * @returns {Promise<void>} Resolves once the label set is loaded
     */
    loadLabelSet: async () => {
      try {
        me.ontology = await me.host.labelSet();
      } catch (err) {
        console.error("cannot load a label set:", err.message);
      }
    },

    /** Configuration of the layers from the URL parameters.
     * The function waits for the layers tool to be loaded before configuring the layers.
     * @returns {void}
     */
    _configureLayersFromParams: () => {
      const timer = setInterval(() => {
        if (me.tools.layers) {
          clearInterval(timer);
          me.tools.layers.loadFromParam(me.params.layers);
        }
      }, 200);
    },

    /**
        * @param {Object} obj DZI json configuration object
        * @returns {void}
        */
    // eslint-disable-next-line complexity
    initOpenSeadragon: (obj) => {
      if( me.debug>1 ) { console.log("json file:", obj); }

      // set up the ImageInfo array and me.imageOrder array
      for( let i = 0; i < obj.tileSources.length; i += 1 ) {
        // name is either the index of the tileSource or a named specified in the json file
        const name = ((obj.names && obj.names[i]) ? String(obj.names[i]) : String(i));
        me.imageOrder.push(name);
        me.ImageInfo[name] = {
          source: obj.tileSources[i],
          Regions: [],
          RegionsToRemove: []
        };
      }

      // set default values for new regions (general configuration)
      if (typeof me.config.defaultStrokeColor === "undefined") {
        me.config.defaultStrokeColor = 'black';
      }
      if (typeof me.config.defaultStrokeWidth === "undefined") {
        me.config.defaultStrokeWidth = 1;
      }
      if (typeof me.config.defaultFillAlpha === "undefined") {
        me.config.defaultFillAlpha = 0.5;
      }
      // set default values for new regions (per-brain configuration)
      if (obj.configuration) {
        if (typeof obj.configuration.defaultStrokeColor !== "undefined") {
          me.config.defaultStrokeColor = obj.configuration.defaultStrokeColor;
        }
        if (typeof obj.configuration.defaultStrokeWidth !== "undefined") {
          me.config.defaultStrokeWidth = obj.configuration.defaultStrokeWidth;
        }
        if (typeof obj.configuration.defaultFillAlpha !== "undefined") {
          me.config.defaultFillAlpha = obj.configuration.defaultFillAlpha;
        }
      }

      // init slider that can be used to change between slices

      if(me.params.slice === "undefined" || typeof me.params.slice === "undefined") { // this is correct: the string "undefined", or the type
        me.initSlider(0, obj.tileSources.length, 1, Math.round(obj.tileSources.length / 2));
        const newIndex = Math.floor(obj.tileSources.length / 2);
        me.currentImage = me.imageOrder[newIndex];
        me.addSliceToURL(newIndex);
      } else {
        me.initSlider(0, obj.tileSources.length, 1, me.params.slice);
        me.currentImage = me.imageOrder[[parseInt(me.params.slice, 10)]];
      }

      // display slice number
      me.dom.querySelector("#slice-number").textContent = `Slice ${me.currentImage}`;

      me.params.tileSources = obj.tileSources;
      if (typeof obj.fileID !== 'undefined') {
        me.fileID = obj.fileID;
      } else {
        me.fileID = me.source + '_' + me.section;
      }
      me.viewer = new OpenSeadragon({
        // id: "openseadragon1",
        element: me.dom.querySelector("#openseadragon1"),
        prefixUrl: "/lib/openseadragon/images/",
        tileSources: [],
        showReferenceStrip: false,
        referenceStripSizeRatio: 0.2,
        showNavigator: true,
        sequenceMode: false,
        // navigatorId: "myNavigator",
        navigatorPosition: "BOTTOM_RIGHT",
        homeButton:"homee",
        maxZoomPixelRatio:10,
        preserveViewport: true,
        // debugMode: true,
        imageSmoothingEnabled: false,
        // tile requests started per screen frame: with OpenSeadragon's 1, a view waits a frame per tile
        maxTilesPerFrame: 8,
        timeout: 120000
      });

      /* The navigator draws with the canvas drawer, not WebGL. OSD 6.0.2 builds the
         navigator with `drawer: this.drawer.getType()` (openseadragon.js:8815) — a single
         resolved type instead of the candidate list — so the navigator's WebGL drawer has
         `_canvasFallbackAllowed === false`. Cross-origin DZI tiles taint the canvas (we do
         not set crossOriginPolicy), WebGL texture creation then fails, and with no fallback
         the navigator renders nothing. The main viewer is unaffected: it keeps 'canvas' in
         its own candidate list and falls back per-image. The thumbnail is ~236x146, so
         drawing it with canvas costs nothing. Remove once OSD passes the candidate list. */
      if (me.viewer.navigator) {
        me.viewer.navigator.requestDrawer('canvas');
      }

      // open the currentImage
      me.viewerOpenImage(me.ImageInfo[me.currentImage]);

      // add the scalebar
      me.viewer.scalebar({
        type: OpenSeadragon.ScalebarType.MICROSCOPY,
        minWidth:'150px',
        pixelsPerMeter:obj.pixelsPerMeter,
        color:'black',
        fontColor:'black',
        backgroundColor:"rgba(255, 255, 255, 0.5)",
        barThickness:4,
        location: OpenSeadragon.ScalebarLocation.TOP_RIGHT,
        xOffset:5,
        yOffset:5
      });

      /* fixes https://github.com/r03ert0/microdraw/issues/142  */
      me.viewer.scalebarInstance.divElt.style.pointerEvents = `none`;

      // add screenshot
      me.viewer.screenshot({
        showOptions: false, // Default is false
        // keyboardShortcut: 'p', // Default is null
        // The screenshot tool has its own button in the toolbar. The plugin's OSD
        // button needs selection_*.png, which OSD does not ship (they 404).
        showScreenshotControl: false
      });

      // initialise paperjs
      me._createCanvasAndAddToPaper();

      // add handlers: update section name, animation, page change, mouse actions
      me.viewer.addHandler('open', function () {
        me.initAnnotationOverlay();
      });
      me.viewer.addHandler('animation', me.transform);
      me.viewer.addHandler("animation-start", function () {
        me.isAnimating = true;
      });
      me.viewer.addHandler("animation-finish", function () {
        me.isAnimating = false;
      });
      me.viewer.addHandler("page", function (data) {
        console.log("page", data.page, me.params.tileSources[data.page]);
      });

      // event listener for tile opened
      me.viewer.addHandler("open", me.handleImageOpened);

      me.viewer.addViewerInputHook({hooks: [
        {tracker: 'viewer', handler: 'clickHandler', hookHandler: me.clickHandler},
        {tracker: 'viewer', handler: 'pressHandler', hookHandler: me.pressHandler},
        {tracker: 'viewer', handler: 'releaseHandler', hookHandler: me.releaseHandler},
        {tracker: 'viewer', handler: 'dragHandler', hookHandler: me.dragHandler},
        // {tracker: 'viewer', handler: 'dragEndHandler', hookHandler: me.dragEndHandler},
        {tracker: 'viewer', handler: 'scrollHandler', hookHandler: me.scrollHandler}
      ]});

      // initialise layers
      if( me.params.layers ) {
        me._configureLayersFromParams();
      }

      if( me.debug>1 ) { console.log("< initOpenSeadragon resolve: success"); }
    },

    /**
        * @return {void}
        */
    toggleMenu: function () {
      if( me.dom.querySelector('#menuBar').style.display === 'none' ) {
        me.dom.querySelector('#menuBar').style.display = 'block';
        me.dom.querySelector('#menuButton').style.display = 'none';
      } else {
        me.dom.querySelector('#menuBar').style.display = 'none';
        me.dom.querySelector('#menuButton').style.display = 'block';
      }
    },

    /**
        * @desc Say on the page why the source cannot be shown
        * @param {Error} err What went wrong
        * @returns {void}
        */
    showSourceError: (err) => {
      const box = document.createElement('div');
      box.id = 'sourceError';
      box.setAttribute('role', 'alert');
      box.style.cssText = 'position:absolute;left:0;right:0;top:40%;z-index:20;text-align:center;padding:0 2em;color:black';
      box.textContent = `This image cannot be shown: ${err.message}`;
      (me.dom.querySelector('#openseadragon1') || me.dom).appendChild(box);
    },

    init: async function (dom, host) {
      me.dom = dom;

      // loaded beside the other scripts, and only if no host was given
      const webHost = host ? null : me.loadScript('/js/web-host.js');

      await me.loadConfiguration();

      me.params = me.deparam();

      /* recognised parameters:
         source: url of an image (.dzi, tile service, OME-Zarr store) or of a JSON list of images
         slice: initial slice to display
         project: project name
         displayTools: show or hide the tools
         layers: initialise the list of layers
      */

      if (me.params.displayTools === 'false') {
        me.dom.querySelector('#menuBar').style.display='none';
      }

      if( me.config.useDatabase ) {
        me.section = me.currentImage;
        me.source = me.params.source;
        if(typeof me.params.project !== 'undefined') {
          me.project = me.params.project;
        }
      }

      if (webHost) {
        await webHost;
        host = window.MicrodrawWebHost.create({project: me.project});
      }
      me.host = host;

      me.labelSetReady = me.loadLabelSet();
      me.initMicrodraw();

      let json;
      try {
        json = await me.loadSourceJson();
        // for loading the bigbrain
        if (json.tileCodeY) {
          json.tileSources = json.tileCodeY;
        }
        if (json.tileSources) {
          // OMEZarrTileSource must be registered on OpenSeadragon before initOpenSeadragon()
          // calls viewer.open(). Its 1.6 MB bundle is loaded only when a source needs it.
          // Relative store addresses are resolved against the current page, so the same
          // data.json works whatever host and port it is served from.
          json.tileSources = await PageHelpers.prepareTileSources(json.tileSources, me.loadScript, window.location.href);
        }
      } catch (err) {
        me.showSourceError(err);
        throw err;
      }

      me.initOpenSeadragon(json);
    }
  };

  return me;
}());

window.Microdraw = Microdraw;

/*
  // Log microdraw
  //microdrawDBSave(JSON.stringify(myOrigin), "entered", null);

  // load SVG overlay from localStorage
  microdrawDBLoad();
  //load();
*/
//})();
