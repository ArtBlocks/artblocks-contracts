(() => {
  // IPFS gateway fallback. Touches only content-addressed URLs: https://<host>/ipfs/<cid>... and
  // https://<cid>.ipfs.<host>/... . A CID is a hash of the content, so any gateway serving it returns the same bytes.
  // Order: the URL the project asked for, then the core contract's preferred IPFS gateway (tokenData).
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
      const g = tokenData.preferredIPFSGateway;
      return g ? String(g).replace(/[/]+$/, "") + "/" : "";
    } catch (e) {
      return "";
    }
  };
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

  // fetch: on a network error or a non-OK status, try the core's gateway.
  const F = window.fetch;
  window.fetch = async function (input, init) {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input && input.url;
    const cs = url ? candidates(url) : [];
    if (cs.length < 2) return F.call(this, input, init);
    try {
      const r = await F.call(this, input, init);
      if (r.ok) return r;
    } catch (e) {}
    return F.call(this, cs[1], init);
  };

  // img, audio, video, source and script: on error, swallow the event and try the core's gateway.
  const wrapSrc = (C, retry) => {
    const d = Object.getOwnPropertyDescriptor(C.prototype, "src");
    if (!d || !d.set) return;
    Object.defineProperty(C.prototype, "src", {
      configurable: true,
      enumerable: d.enumerable,
      get() {
        return d.get.call(this);
      },
      set(v) {
        const cs = candidates(String(v));
        if (cs.length < 2) return d.set.call(this, v);
        const el = this;
        const onErr = (ev) => {
          el.removeEventListener("error", onErr, true);
          ev.stopImmediatePropagation();
          retry(el, cs[1], d);
        };
        el.addEventListener("error", onErr, true);
        el.addEventListener(
          "load",
          () => el.removeEventListener("error", onErr, true),
          { capture: true, once: true }
        );
        d.set.call(el, cs[0]);
      },
    });
  };
  const again = (el, next, d) => d.set.call(el, next);
  wrapSrc(HTMLImageElement, again);
  wrapSrc(HTMLMediaElement, again);
  wrapSrc(HTMLSourceElement, again);
  // A script element loads once, so the retry is a new element, whose outcome is reported on the original.
  wrapSrc(HTMLScriptElement, (el, next, d) => {
    const s = document.createElement("script");
    for (const a of el.attributes)
      if (a.name !== "src") s.setAttribute(a.name, a.value);
    s.onload = () => el.dispatchEvent(new Event("load"));
    s.onerror = () => el.dispatchEvent(new Event("error"));
    d.set.call(s, next);
    (el.parentNode || document.head).appendChild(s);
  });
  const SA = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (n, v) {
    if (
      String(n).toLowerCase() === "src" &&
      (this instanceof HTMLImageElement ||
        this instanceof HTMLMediaElement ||
        this instanceof HTMLSourceElement ||
        this instanceof HTMLScriptElement)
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

  // import() cannot be intercepted. Before a script that calls it runs, map each IPFS gateway it hard-codes onto the
  // core's gateway with an import map: a redirect, not a fallback. Only while the document has no import map, since
  // some browsers allow one per document.
  new MutationObserver((records) => {
    const g = gateway();
    if (!g) return;
    for (const r of records)
      for (const n of r.addedNodes) {
        const t =
          n.tagName === "SCRIPT" && n.type !== "importmap" ? n.textContent : "";
        if (
          !t ||
          t.indexOf("import(") < 0 ||
          document.querySelector("script[type=importmap]")
        )
          continue;
        const imports = {};
        for (const p of new Set(
          t.match(/https?:[/][/][A-Za-z0-9.:-]+[/]ipfs[/]/g) || []
        ))
          if (p !== g) imports[p] = g;
        if (!Object.keys(imports).length) continue;
        const m = document.createElement("script");
        m.type = "importmap";
        m.textContent = JSON.stringify({ imports });
        n.parentNode.insertBefore(m, n);
      }
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
