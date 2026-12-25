/**
 * Closes the two network paths that CSP leaves open inside an HTML artifact.
 *
 * - WebRTC: Chromium ignores the CSP `webrtc` directive. Removing
 *   RTCPeerConnection is not enough on its own, because a nested frame gets a
 *   fresh copy of it and `frame-src 'none'` does not cover `srcdoc`.
 * - `<link rel=preconnect|dns-prefetch>` opens connections CSP does not check.
 *
 * So artifacts get no nested frames and no link elements. Markup reaches the
 * parser from two places: this response (filtered by stripBlockedTags) and
 * script. Trusted Types sends every script-made HTML string through the one
 * "default" policy below. The remaining DOM entry points are wrapped here. All
 * of it runs before artifact code, in the only realm that code can reach.
 */
const BLOCKED_TAGS = "iframe|frame|frameset|fencedframe|portal|object|embed|link";

/** Extra CSP that makes the default policy unavoidable where it is supported. */
export const LOCKDOWN_CSP = ["require-trusted-types-for 'script'", "trusted-types default"];

/** Renames blocked tags, so the parser sees an unknown, inert element. */
export function stripBlockedTags(markup: string): string {
  return markup.replace(new RegExp(`<(?=(?:${BLOCKED_TAGS})(?![a-z0-9-]))`, "gi"), "<blocked-");
}

export const LOCKDOWN_SCRIPT = `(() => {
  const apply = Reflect.apply;
  const define = Object.defineProperty;
  for (const name of Object.getOwnPropertyNames(window)) {
    if (/^(webkit)?RTC|^XSLTProcessor$/.test(name)) {
      try { define(window, name, { value: undefined, writable: false, configurable: false }); } catch {}
    }
  }
  // Keep our own patterns working even if a page edits the built-ins.
  const tag = () => /<(?=(?:${BLOCKED_TAGS})(?![a-z0-9-]))/gi;
  const name = /^(?:[^:]*:)?(?:${BLOCKED_TAGS})$/i;
  const replace = RegExp.prototype[Symbol.replace];
  const test = RegExp.prototype.test;
  Object.freeze(RegExp.prototype);
  const clean = (html) => apply(replace, tag(), ["" + html, "<blocked-"]);
  const refuse = (what) => { throw new DOMException(what + " is not available in an artifact.", "NotSupportedError"); };
  const wrap = (owner, key, make) => {
    const original = owner && owner[key];
    if (typeof original !== "function") return;
    define(owner, key, { value: make(original), writable: false, configurable: false });
  };
  if (window.trustedTypes) {
    trustedTypes.createPolicy("default", {
      createHTML: clean,
      createScript: (text) => text,
      createScriptURL: (url) => url,
    });
  }
  const documentProto = Document.prototype;
  wrap(documentProto, "createElement", (original) => function (tagName, options) {
    const wanted = "" + tagName;
    if (apply(test, name, [wanted])) refuse("<" + wanted + ">");
    return apply(original, this, [wanted, options]);
  });
  wrap(documentProto, "createElementNS", (original) => function (namespace, tagName, options) {
    const wanted = "" + tagName;
    if (apply(test, name, [wanted])) refuse("<" + wanted + ">");
    return apply(original, this, [namespace, wanted, options]);
  });
  // Creates its root element straight from a tag name.
  wrap(DOMImplementation.prototype, "createDocument", () => () => refuse("createDocument"));
  // Split writes could assemble a tag the filter never sees whole.
  for (const key of ["write", "writeln"]) wrap(documentProto, key, () => () => refuse("document." + key));
  // XML can spell a tag name with entities, so only plain HTML is parsed.
  wrap(DOMParser.prototype, "parseFromString", (original) => function (text, type) {
    const wanted = "" + type;
    if (wanted !== "text/html") refuse("Parsing " + wanted);
    return apply(original, this, [text, wanted]);
  });
  // A customized built-in constructor would make a frame without createElement.
  wrap(CustomElementRegistry.prototype, "define", (original) => function (elementName, constructor) {
    return apply(original, this, [elementName, constructor]);
  });
  // Streaming parsers take HTML in pieces, like document.write.
  for (const owner of [Element.prototype, ShadowRoot.prototype, documentProto, Document]) {
    for (const key of Object.getOwnPropertyNames(owner)) {
      if (/^stream/i.test(key)) wrap(owner, key, () => () => refuse(key));
    }
  }
})();`;
