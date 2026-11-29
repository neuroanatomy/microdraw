/*
  What the chat/script area last showed, kept in the browser's localStorage:
  "Chat", "Script" or "none" (closed). One setting for all datasets and
  projects.
*/
window.TextInputMemory = (function () {
  const key = "microdraw.textInput";

  return {

    /**
     * @param {string} mode "Chat", "Script" or "none", as MUI.chose3state gives it
     * @returns {void}
     */
    save: (mode) => {
      try {
        window.localStorage.setItem(key, mode);
      } catch (e) {
        // no storage: the choice lasts as long as the page
      }
    },

    /**
     * @desc Set the area as it was last left (the chat is open by default).
     * Call once the buttons have their handlers and the script console exists.
     * @param {Document|ShadowRoot} dom Where the viewer is
     * @returns {void}
     */
    restore: (dom) => {
      let mode = null;
      try {
        mode = window.localStorage.getItem(key);
      } catch (e) {
        // no storage: nothing remembered
      }
      // the button to click: the pressed one (Chat) to close the area, or Script
      const id = {none: "#bubble", Script: "#script"}[mode];
      const button = id && dom.querySelector(id);
      if (!button) { return; }
      button.click();
      // showing the script focuses it, which would take the keyboard shortcuts
      if (mode === "Script" && dom.activeElement) { dom.activeElement.blur(); }
    }
  };
}());
