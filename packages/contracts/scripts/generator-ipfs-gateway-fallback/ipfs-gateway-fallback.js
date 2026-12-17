(() => {
  // IPFS gateway fallback, for data. Touches only content-addressed URLs: https://<host>/ipfs/<cid>... and
  // https://<cid>.ipfs.<host>/... . When a request for one fails, it requests the same path once more from the core
  // contract's preferred IPFS gateway (tokenData.preferredIPFSGateway). A CID is a hash of the content, so the retry
  // asks for the same bytes.
  // It covers fetch (GET and HEAD) and img, audio and video elements, whether the page sets their src or they come
  // from markup. It never retries a script or redirects import(), since the core's gateway is a value the core's
  // admin can change. Nothing checks a retried response against its CID, and the page decides what the bytes become:
  // a page that runs fetched bytes as code (WebAssembly, a decoder worker, markup set with innerHTML) runs what the
  // core's gateway returns. It leaves source elements alone: Chromium and WebKit do not try a source again, or a new
  // one, while the media element waits after its sources failed. It uses the core's gateway only if that is an https
  // URL.
  // Written without backslashes, single quotes or backticks so it can be a Solidity string constant.
  if (window.__abIpfsGatewayFallback) return;
  window.__abIpfsGatewayFallback = 1;
  const CID = "[A-Za-z0-9]{46,}";
  const PATH_RE = new RegExp("^https?://[^/?#]+/ipfs/(" + CID + ".*)$");
  const SUB_RE = new RegExp("^https?://(" + CID + ")[.]ipfs[.][^/?#]+(/.*)?$");
  const ipfsPath = (u) => {
    let m = PATH_RE.exec(u);
    if (m) return m[1];
    m = SUB_RE.exec(u);
    return m ? m[1] + (m[2] || "") : null;
  };
  const gateway = () => {
    try {
      const g = String(tokenData.preferredIPFSGateway || "");
      return new URL(g).protocol === "https:"
        ? g.replace(/[/]+$/, "") + "/"
        : "";
    } catch (e) {
      return "";
    }
  };
  // [the absolute URL, the same path on the core's gateway], or [u] when there is nothing to fall back to.
  const candidates = (u) => {
    let abs;
    try {
      abs = new URL(u, document.baseURI).href;
    } catch (e) {
      return [u];
    }
    const p = ipfsPath(abs);
    const g = gateway();
    return p && g && g + p !== abs ? [abs, g + p] : [u];
  };

  // fetch: on a network error or a non-OK status, retry a GET or HEAD at the core's gateway, with the same settings.
  // An opaque (no-cors) response is a success the page cannot read, so it is returned as is. If the retry fails too,
  // the caller gets the original outcome, unless the caller aborted.
  const F = window.fetch;
  window.fetch = async function (input, init) {
    const req = input instanceof Request ? input : null;
    const method = String(
      (init && init.method) || (req ? req.method : "GET")
    ).toUpperCase();
    const cs =
      method === "GET" || method === "HEAD"
        ? candidates(req ? req.url : String(input))
        : [];
    if (cs.length < 2) return F.call(this, input, init);
    let res, err;
    try {
      res = await F.call(this, input, init);
      if (res.ok || res.type === "opaque" || res.type === "opaqueredirect")
        return res;
    } catch (e) {
      if (e && e.name === "AbortError") throw e;
      err = e;
    }
    try {
      const next = await F.call(
        this,
        req ? new Request(cs[1], req) : cs[1],
        init
      );
      if (next.ok || !res) return next;
    } catch (e) {
      // An abort during the retry is the caller's, so it wins over the original outcome.
      if (e && e.name === "AbortError") throw e;
      if (!res) throw err;
    }
    return res;
  };

  // img, audio and video whose src the page sets (the src property, setAttribute or new Audio(url)): when the element
  // reports an error for that URL, swallow the event and try the core's gateway once. A success, or a new src, ends
  // the watch, so later errors reach the page.
  const kinds = [];
  const watching = new WeakMap();
  const setBySrc = new WeakSet();
  const wrapSrc = (C, success, retry) => {
    const d = Object.getOwnPropertyDescriptor(C.prototype, "src");
    if (!d || !d.set) return;
    kinds.push([C, d, retry]);
    Object.defineProperty(C.prototype, "src", {
      configurable: true,
      enumerable: d.enumerable,
      get() {
        return d.get.call(this);
      },
      set(v) {
        const el = this;
        setBySrc.add(el);
        const stopPrevious = watching.get(el);
        if (stopPrevious) stopPrevious();
        const cs = candidates(String(v));
        if (cs.length < 2) return d.set.call(el, v);
        const stop = () => {
          watching.delete(el);
          el.removeEventListener("error", onError, true);
          if (success) el.removeEventListener(success, stop, true);
        };
        const onError = (ev) => {
          // A capturing listener also sees errors of the element's children (a media element's sources).
          if (ev.target !== el) return;
          stop();
          // The src changed some other way: the error is not about this URL.
          if (d.get.call(el) !== cs[0]) return;
          ev.stopImmediatePropagation();
          retry(el, cs[1], d);
        };
        watching.set(el, stop);
        el.addEventListener("error", onError, true);
        if (success) el.addEventListener(success, stop, true);
        d.set.call(el, v);
      },
    });
  };
  wrapSrc(HTMLImageElement, "load", (el, next, d) => d.set.call(el, next));
  // A new src reloads the media element, which pauses it, so a pending play() is repeated.
  wrapSrc(HTMLMediaElement, "loadedmetadata", (el, next, d) => {
    const playing = !el.paused;
    d.set.call(el, next);
    if (playing) el.play().catch(() => {});
  });
  // img, audio and video from markup load without the setter. Their errors are caught on the way to them: once per
  // URL, and for audio and video only while nothing has loaded, since a later error is not about loading the URL.
  const retried = new WeakMap();
  window.addEventListener(
    "error",
    (ev) => {
      const el = ev.target;
      const k = kinds.find((k) => el instanceof k[0]);
      if (
        !k ||
        setBySrc.has(el) ||
        (el instanceof HTMLMediaElement && el.readyState > 0)
      )
        return;
      const cs = candidates(k[1].get.call(el));
      if (cs.length < 2 || retried.get(el) === cs[0]) return;
      retried.set(el, cs[0]);
      ev.stopImmediatePropagation();
      k[2](el, cs[1], k[1]);
    },
    true
  );
  const SA = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (n, v) {
    if (
      String(n).toLowerCase() === "src" &&
      (this instanceof HTMLImageElement || this instanceof HTMLMediaElement)
    ) {
      this.src = v;
      return;
    }
    return SA.call(this, n, v);
  };
  const A = window.Audio;
  if (A) {
    window.Audio = function (src) {
      const a = new A();
      if (src !== undefined) a.src = src;
      return a;
    };
    window.Audio.prototype = A.prototype;
  }
})();
