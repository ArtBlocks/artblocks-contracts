# Upgrade: IPFS gateway fallback

## Summary

Some project scripts load assets from an IPFS gateway written into the script. Several of those gateways have since
gone offline or now restrict access, so the projects' on-chain documents stop at p5's "Loading..." screen or render
nothing. The content is still on IPFS. A CID is a hash of the content, so any gateway that serves it is asked for the
same bytes.

When a token's core contract is a flex contract that sets a preferred IPFS gateway, the generator now adds a small
script after the token data. When a request for a content-addressed IPFS URL fails, the script requests the same path
once more from that gateway, if that is an https URL. It does this for `fetch` requests and `img`, `audio` and `video`
elements, never for scripts or `import()`. Every other document is unchanged.

## Affected projects

On mainnet, 52 projects are on the 11 core contracts that set a preferred IPFS gateway. Their documents gain the script.
For most of them nothing else changes, because their requests succeed. These 10, on the Bright Moments core
`0x7c3ea2b7b3befa1115ab51c09f0c9f245c500b18`, render again:

| Project                             | Hard-coded gateway        | Loads with                   |
| ----------------------------------- | ------------------------- | ---------------------------- |
| 人工アイ像                          | `pinata.brightmoments.io` | `fetch`, then p5 `loadImage` |
| Cenotaphs                           | `pinata.brightmoments.io` | `fetch`, then p5 `loadImage` |
| CIVICS                              | `pinata.brightmoments.io` | `fetch`, then p5 `loadImage` |
| Inhabitants                         | `pinata.brightmoments.io` | `fetch`                      |
| Kogei Kats: Komedians N’ Katpanions | `pinata.brightmoments.io` | `fetch`, then p5 `loadImage` |
| Minnesang                           | `pinata.brightmoments.io` | `fetch`, then p5 `loadImage` |
| Neural Fad                          | `pinata.brightmoments.io` | `fetch`, then p5 `loadImage` |
| paracosm                            | `pinata.brightmoments.io` | `fetch`, then p5 `loadImage` |
| Source                              | `pinata.brightmoments.io` | `fetch`, then p5 `loadImage` |
| Paperwork                           | `ipfs.io`                 | `fetch`                      |

The core's preferred gateway, `https://ipfs.brightmoments.io/ipfs`, serves all of their content. The hard-coded
gateway returns 401 (`pinata.brightmoments.io`) or 403 (`ipfs.io`).

Not fixed by this change:

- **INFINITE | 無限** and **Time after vessels** (same core): they load onnxruntime with `import()` from
  `pinata.brightmoments.io`. That is code, which the fallback does not load from the core's gateway (see
  [Trust in the core's gateway](#trust-in-the-cores-gateway)).
- **Totem: Symbols of Change** (same core): its flex asset is a full URL on another restricted gateway, and the core's
  gateway does not serve that content.
- **Hypertype** (`0xbb5471c292065d3b01b2e81e299267221ae9a250`): the core's own preferred gateway,
  `0prod.infura-ipfs.io`, no longer resolves. The core's admin can set a working one with `updateIPFSGateway`.
- **Whispers of Knowledge** (`0x9f79e46a309f804aa4b7b53a1f72c69137427794`): its core sets no preferred IPFS gateway.
- **Generative Couture** (`0x32d4be5ee74376e08038d652d4dc26e62c67f436`): it loads code from the artist's website,
  not from IPFS.

The content of the first four is still pinned on IPFS.

## Trust in the core's gateway

The core's preferred IPFS gateway is a value the core's admin can change at any time, including for projects whose
scripts are locked. Nothing in the document checks a response against its CID. So the script never retries a `script`
element and never redirects `import()`: the gateway's operator cannot use it to replace a project's scripts.

It does retry `fetch`, and the page decides what the bytes become. A page that runs fetched bytes as code runs what the
core's gateway returns. Common loaders do this: WebAssembly loaders built with Emscripten (onnxruntime-web, the
TensorFlow.js WebAssembly backend), three.js decoder workers (`DRACOLoader`, `KTX2Loader`), and fetched SVG or HTML
set with `innerHTML`. The project's own request has to fail first. Images, audio and video only reach decoders, but the
core's gateway can still change what they show.

None of today's 52 projects runs fetched bytes from a host it did not choose:

- Raga.fm, Neural Prometheus, Cry Me A... and Hypertype load code from `tokenData.preferredIPFSGateway` themselves.
- INFINITE | 無限 and Time after vessels would fetch onnxruntime's WebAssembly only after an `import()` of onnxruntime
  from the same host has succeeded. The fallback does not touch that `import()`.
- Overture loads its Unity build from a host that is not an IPFS gateway, which the fallback does not touch.
- Spongenuity's Portrait Lab would put a fetched SVG into the page, but its own library no longer loads (403), so it
  stops before that.
- The other projects' code and markup sinks (`eval`, `innerHTML`, blob workers, script elements) take only strings the
  project builds itself or URLs the fallback does not touch.

That list covers today's mainnet projects. Every later project on a flex core that sets a preferred IPFS gateway gets
the script too, on any chain, so this is a standing trust in the operator of that gateway.

Checking each response against its CID would remove this trust. The Bright Moments gateway serves the CAR responses
that would need, but verifying them in the document means parsing CAR, dag-pb and UnixFS data, which would make the
script much larger, and the runtime is already 20,725 of the 24,576 bytes a contract can have.

### Known issue, not changed here

The generator writes a flex core's strings into the token data unescaped: the preferred IPFS and Arweave gateways and
the external asset dependencies' CIDs go into the template literal passed to `JSON.parse`. A core's admin can
therefore already add script to every token document of a flex core with `updateIPFSGateway`. This predates the
upgrade, which does not change it. The new trust the upgrade adds goes to the operator of the gateway host, who may not
be the core's admin.

## Change

- **`IpfsGatewayFallbackScript.sol`**: the script, as a file-level constant. It is generated by
  `scripts/generator-ipfs-gateway-fallback/build.sh` from `ipfs-gateway-fallback.js`. The build refuses a minified
  script with a backslash, a single quote, a backtick, `</` or a newline, so the constant is a plain Solidity string and
  cannot close its own tag. It is 2,554 bytes.
- **`GenArt721GeneratorV0`**: `_getTokenData` reads the core's preferred IPFS gateway once and records whether it is
  set. `_pushHead` emits the script after the token data script and any import map when it is.
- **`GenArt721GeneratorV0ScriptyReferenceMock`** emits the same script in the same place, so the differential suite
  still compares like with like.

The script:

- touches only URLs of the form `https://<host>/ipfs/<cid>...` or `https://<cid>.ipfs.<host>/...`, and uses the core's
  gateway only if it is an https URL;
- wraps `fetch` for `GET` and `HEAD`. On a network error or a non-OK status, it repeats the request at the core's
  gateway with the same settings (a `Request`'s headers, mode, credentials and signal included). An opaque (`no-cors`)
  response is a success the page cannot read, so it is returned as is. An aborted request is not repeated, and an
  abort during the repeat rejects with `AbortError`. If the repeat fails too, the caller gets the original response or
  error;
- wraps the `src` of `img`, `audio` and `video` elements, including through `setAttribute` and `new Audio(url)`. When
  the element reports an error for the URL the page set, it suppresses that event and sets the same path on the core's
  gateway, so the project's own handler only sees the final outcome. A successful load (`load`, or `loadedmetadata`
  for media) or a new `src` ends the watch, so later errors reach the page. A media element that was playing is played
  again after the retry;
- covers `img`, `audio` and `video` elements created from markup, which load without the `src` setter: a capturing
  `error` listener on `window` retries them once per URL, and audio and video only while nothing has loaded;
- leaves `source` elements alone: Chromium and WebKit do not try a source again, or a new one, once the media
  element's source selection has failed. No mainnet project script uses `source` elements;
- runs once per document, even if a document contains it twice.

No ABI or storage layout change. The runtime grows from 18,061 to 20,725 bytes.

## Verification

- **Unit tests:** the script appears once, immediately after the token data, when a flex core sets a preferred IPFS
  gateway, and in `getTokenHtmlBase64EncodedDataUri` too. It does not appear when a flex core sets no gateway, or for a
  core that is not flex. The constant contains no `</` before its closing tag, and no script element handling, import
  map or `MutationObserver`.
- **Differential suite:** unchanged and passing, with the reference emitting the same script.
- **Browser scenarios** (Chromium, Firefox and WebKit, against two local gateways, one refusing a CID):
  - fallback: `img`, `audio` `src`, markup `img` and `audio`, and `fetch` load from the core's gateway; a final failure
    reaches the page once; a gateway that is not https is not used;
  - an element reused after a success keeps its new `src`, and its later error reaches the page;
  - audio that was playing, or set to autoplay, plays after the retry (`paused` is still false when the error fires);
  - a `no-cors` success is returned without a retry; a retried `Request` keeps its headers; a `POST` is not retried;
    when both gateways fail, `fetch` returns the original status; an abort during the retry rejects with `AbortError`;
  - a failing `source`, `script` or `import()` is not retried, and no import map is added.
- **Mainnet fork** (block 26,651,813), the new implementation swapped into the generator proxy, the first token of all
  957 projects rendered with both implementations:
  - 905 documents are byte-identical;
  - 52 differ only by the script, inserted right after the token data;
  - those 52 are exactly the projects whose core sets a preferred IPFS gateway.
- **Gas:** about 19,000 to 38,000 more for a document with the script (CIVICS 3,410,872 to 3,440,870; Raga.fm
  7,445,025 to 7,482,550; Marfa: Outtakes 400,175 to 419,674), and about 263 more for one without it (Fidenza,
  Chromie Squiggle).
- **Browsers:** the documents the fork returned for the 17 broken projects and 12 working ones, in Chromium. The
  10 projects in the first table load every IPFS asset and draw; the other broken projects are unchanged; working
  projects load the same assets and draw as before. The same script in the off-chain generator's documents for those
  projects draws them identically, and the 10 also draw in Firefox and WebKit.

## Rollout

The same procedure as [earlier generator upgrades](./GenArt721GeneratorV0-onchain-status-na.md#rollout): deploy the
implementation through the ImmutableCreate2Factory (`0x0000000000ffe8b47b3e2130213b802212439497`) with the zero
salt, then the ProxyAdmin owner points each generator proxy at it. No registry step.

**Rollback:** point the proxies back at `0xb51715d1Fb063Ad9d8F1fc77FD32F130e51CF17c`.

## Rollout record

Implementation `0x2EeA3624ba1dFAC09A03935F361340D13c20bBe5`, at the same address on both chains (CREATE2, all-zero
salt, initcode hash `0x7c08529c6ef7dff861539b847217d5dd965fa7abcea13f26a409a5d7bf42413d`), built from `7b259082` and
verified on Etherscan and Sourcify (exact match) on both chains.

| Step                             | Network | Date       | Transaction                                                                                                             |
| -------------------------------- | ------- | ---------- | ----------------------------------------------------------------------------------------------------------------------- |
| implementation deployed          | sepolia | 2026-12-18 | [`0xe6b041aa…f9e2`](https://sepolia.etherscan.io/tx/0xe6b041aad851f20fa80a31530dcfad08a0bf9392acd10ca6954f06363cfdf9e2) |
| proxies upgraded (dev + staging) | sepolia | 2026-12-18 | [`0x9f8bc482…aad5`](https://sepolia.etherscan.io/tx/0x9f8bc482b41064548cd5b7611782f5d976a31a9df9fbe4f7e7e9f5b5bcc3aad5) |
| implementation deployed          | mainnet | 2026-12-18 | [`0xe2096e05…7216`](https://etherscan.io/tx/0xe2096e053d5e571e11699a695476550225a11cafb204112b2084cac0c7a57216)         |
| proxy upgraded                   | mainnet | 2026-12-18 | [`0x818ce7d2…c854`](https://etherscan.io/tx/0x818ce7d299c6f6b24db5e63d61a1e019bbdec0f359eb219a1ff692984245c854)         |

After each upgrade, the live state was forked at its current block and every check token was rendered with the new
implementation, then again with `0xb517…F17c` put back in the same block:

- **Sepolia:** 22 tokens on each generator: the 16 check tokens, plus the first token of 6 projects on two staging
  cores that set a preferred IPFS gateway. 32 pages are byte-identical. 6 differ only by the script, immediately after
  the token data: the three projects of the one such core the generators support, on both generators. The other 6
  revert with both implementations (that core is not supported). Statuses unchanged.
- **Mainnet:** the first token of all 957 listed projects, plus the earlier check tokens (962 in all). 908 pages are
  byte-identical. 54 differ only by the script, and they are exactly the tokens whose core sets a preferred IPFS
  gateway. Statuses unchanged. Gas: +208 to +1,044 for a page without the script, +19,249 to +44,237 with it.

The pages matched the fork rehearsals, run before each deploy, exactly. In the on-chain viewer, the 10 projects in the
first table now load their assets from the core's gateway and draw.

The `.openzeppelin` manifests for both networks record the new implementation. Its storage layout and types are
identical to `0xb517…F17c`'s, apart from compiler AST ids.
