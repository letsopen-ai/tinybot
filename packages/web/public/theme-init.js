(function () {
  var KEY = "tinybots.appearance";
  var LIGHT_THEME_COLOR = "#05CA47";
  var DARK_THEME_COLOR = "#151b20";
  var mq =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)")
      : null;

  function preference() {
    try {
      var stored = window.localStorage.getItem(KEY);
      if (stored === "system" || stored === "light" || stored === "dark") return stored;
    } catch (error) {
      // Storage can be unavailable; fall back to following the OS.
    }
    return "system";
  }

  function apply() {
    var pref = preference();
    var scheme =
      pref === "light" || pref === "dark"
        ? pref
        : mq && mq.matches
          ? "dark"
          : "light";
    var root = document.documentElement;
    root.setAttribute("data-appearance", pref);
    root.setAttribute("data-scheme", scheme);
    root.style.colorScheme = scheme;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", scheme === "dark" ? DARK_THEME_COLOR : LIGHT_THEME_COLOR);
    }
  }

  apply();

  if (mq) {
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", apply);
    } else if (typeof mq.addListener === "function") {
      mq.addListener(apply);
    }
  }
  window.addEventListener("storage", function (event) {
    if (event.key === KEY || event.key === null) apply();
  });
})();
