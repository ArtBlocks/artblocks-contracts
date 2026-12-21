// SPDX-License-Identifier: LGPL-3.0-only
// Created By: Art Blocks Inc.

/**
 * Renders the first token of every project the generator supports, in headless Chromium with
 * the network blocked, and records every request the page makes. Requests the project's
 * dependency or Flex assets account for are left out: `getOnChainStatus` already reports them.
 * What remains is content the generator cannot see in the project's script, and the scan
 * proposes `getProjectOffChainContent` flags for it:
 *
 * - an IPFS or Arweave URL whose CID is not one of the project's Flex assets: 1
 * - any other URL: 2
 * - a JSON-RPC POST or a WebSocket: 4 (live data)
 *
 * The proposal is a starting point for review, not the answer: a call to an API over GET is
 * proposed as a web host, and a request a page makes only after a click is not seen at all.
 * Reviewed values go in `REVIEWED_OFF_CHAIN_CONTENT` in `config.ts`.
 *
 * Usage:
 *   npx hardhat run scripts/project-off-chain-content/scan.ts --network mainnet
 *
 * The scan is cached per network. An interrupted scan resumes from its last batch when run
 * again.
 *
 * Options (environment variables):
 *   REFRESH_SCAN=true          discard the cached (or interrupted) scan for this network
 *   SCAN_ONLY=<core>-<id>,...  scan only these projects; with a cached scan, replaces their
 *                              entries in it
 *   SCAN_WAIT_MS=15000         how long each page runs after loading
 *   SCAN_LOAD_TIMEOUT_MS=60000 how long a page gets to load; a page that takes longer still
 *                              runs for SCAN_WAIT_MS, and the report lists it
 *   SCAN_PAGES=4               pages rendered at once
 *   CHROMIUM_EXECUTABLE_PATH   a Chromium or Chrome binary; otherwise Playwright's own
 *                              Chromium (`npx playwright-core install chromium`)
 *
 * Needs an RPC that allows eth_call well above the block gas limit: the heaviest pages take
 * over 100M gas to build.
 */

import { ethers, network } from "hardhat";
import fs from "fs";
import path from "path";
import { chromium, Browser, BrowserServer } from "playwright-core";
import type { Contract } from "ethers";
import { getEnvironment } from "../registry-driven-rendering/config";
import { readGeneratorRegistry } from "../registry-driven-rendering/topology";
import { isRevert } from "../registry-driven-rendering/unregistered";
import {
  OFF_CHAIN_CONTENT,
  REVIEWED_OFF_CHAIN_CONTENT,
  describeOffChainContent,
  projectKey,
} from "./config";

const CACHE_DIR = path.resolve(
  __dirname,
  "..",
  "..",
  "deployments",
  "generator",
  "rollout-baselines"
);
const READ_CONCURRENCY = 8;
const MAX_PROJECTS_PER_CORE = 3000;
const RENDER_GAS = 500_000_000;
const WAIT_MS = Number(process.env.SCAN_WAIT_MS ?? 15_000);
/** A page gets this long to fire its load event. */
const LOAD_TIMEOUT_MS = Number(process.env.SCAN_LOAD_TIMEOUT_MS ?? 60_000);
/** A project gets this long in all (chain reads, build, render) before the scan moves on. */
const PROJECT_TIMEOUT_MS = Math.max(
  5 * 60_000,
  LOAD_TIMEOUT_MS + WAIT_MS + 120_000
);
const PAGES = Number(process.env.SCAN_PAGES ?? 4);

const GENERATOR_ABI = [
  "function getTokenHtml(address, uint256) view returns (string)",
  "function getOnChainStatus(address, uint256) view returns (bool dependencyFullyOnChain, bool injectsDecentralizedStorageNetworkAssets, bool hasOffChainFlexDepRegDependencies)",
];
const REGISTRY_ABI = [
  "function getSupportedCoreContracts() view returns (address[])",
  "function getDependencyNameAndVersionForProject(address, uint256) view returns (string)",
  "function getDependencyDetailsV2(bytes32) view returns ((string nameAndVersion, string licenseType, string preferredCDN, uint24 additionalCDNCount, string preferredRepository, uint24 additionalRepositoryCount, string dependencyWebsite, bool availableOnChain, bytes32 abxfsFileCid, bool loadAsModule, uint8 canvasTagType, uint8 projectScriptTagType, string projectScriptSpecialType))",
  "function getDependencyAdditionalCDN(bytes32, uint256) view returns (string)",
];
const CORE_ABI = [
  "function nextProjectId() view returns (uint256)",
  "function startingProjectId() view returns (uint256)",
  "function ownerOf(uint256) view returns (address)",
  "function projectDetails(uint256) view returns (string, string, string, string, string)",
];

type PageRequest = {
  url: string;
  method: string;
  postData: string | null;
  websocket?: boolean;
};

export type ScannedRequest = { url: string; flag: number };

export type ScannedProject = {
  core: string;
  projectId: number;
  tokenId: string;
  name: string;
  /** getOnChainStatus's first three fields, as [dependency, DSN assets, off-chain flex deps]. */
  status: [boolean, boolean, boolean] | null;
  /** Set when the generator could not build the token's page. */
  renderError?: string;
  /** Set when the page did not load in time, or the browser failed on it. */
  pageError?: string;
  /** The block a project was scanned at, when not the scan's own (a later SCAN_ONLY run). */
  block?: number;
  /** Requests the dependency and Flex assets do not account for, one per distinct URL. */
  requests: ScannedRequest[];
  /** Proposed getProjectOffChainContent value: the union of the requests' flags. */
  proposed: number;
};

export type Scan = {
  network: string;
  generator: string;
  registry: string;
  block: number;
  projects: ScannedProject[];
};

function cachePath(networkName: string): string {
  return path.join(CACHE_DIR, `${networkName}-off-chain-content-scan.json`);
}

/** Written after every batch, so an interrupted scan resumes where it stopped. */
function partialPath(networkName: string): string {
  return path.join(
    CACHE_DIR,
    `${networkName}-off-chain-content-scan.partial.json`
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `promise`, or `fallback()` if it has not settled within `ms`. */
async function within<T>(
  promise: Promise<T>,
  ms: number,
  fallback: () => T
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback()), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function inBatches<T, R>(
  items: T[],
  size: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    results.push(...(await Promise.all(items.slice(i, i + size).map(worker))));
  }
  return results;
}

/** Every project on every supported core that has a first token. */
async function listProjects(
  registry: Contract
): Promise<{ core: string; projectId: number }[]> {
  const only = process.env.SCAN_ONLY;
  if (only) {
    return only.split(",").map((key) => {
      const [core, id] = key.trim().split("-");
      return { core: ethers.utils.getAddress(core), projectId: Number(id) };
    });
  }
  const projects: { core: string; projectId: number }[] = [];
  const cores: string[] = await registry.getSupportedCoreContracts();
  for (const core of cores) {
    const contract = new ethers.Contract(core, CORE_ABI, ethers.provider);
    let next: number;
    try {
      next = (await contract.nextProjectId()).toNumber();
    } catch (error) {
      if (!isRevert(error)) throw error;
      continue;
    }
    let start = 0;
    try {
      start = (await contract.startingProjectId()).toNumber();
    } catch (error) {
      if (!isRevert(error)) throw error;
    }
    const count = Math.min(Math.max(0, next - start), MAX_PROJECTS_PER_CORE);
    const minted = await inBatches(
      Array.from({ length: count }, (_, i) => start + i),
      READ_CONCURRENCY,
      async (projectId) => {
        try {
          await contract.ownerOf(projectId * 1_000_000);
          return projectId;
        } catch (error) {
          if (!isRevert(error)) throw error;
          return null;
        }
      }
    );
    for (const projectId of minted) {
      if (projectId !== null) projects.push({ core, projectId });
    }
  }
  return projects;
}

/** The token data the generator wrote into the page. */
function readTokenData(html: string): any {
  const open = "let tokenData = JSON.parse(`";
  const start = html.indexOf(open);
  if (start < 0) return {};
  const end = html.indexOf("`, (key, value)", start);
  if (end < 0) return {};
  try {
    return JSON.parse(html.slice(start + open.length, end));
  } catch {
    return {};
  }
}

const IPFS_PATH = /\/ipfs\/([A-Za-z0-9]{46,})/;
const IPFS_SUBDOMAIN = /^https?:\/\/([A-Za-z0-9]{46,})\.ipfs\./i;
const ARWEAVE_HOST = /(^|\.)(arweave\.net|ar-io\.net|ar-io\.dev|ar\.io)$/i;
const ARWEAVE_ID = /\/([A-Za-z0-9_-]{43})(?:[/?#]|$)/;

function storageId(url: string): string | null {
  const ipfs = IPFS_PATH.exec(url) ?? IPFS_SUBDOMAIN.exec(url);
  if (ipfs) return ipfs[1];
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  if (!ARWEAVE_HOST.test(host)) return null;
  const arweave = ARWEAVE_ID.exec(new URL(url).pathname);
  return arweave ? arweave[1] : null;
}

type Declared = { urlPrefixes: string[]; storageIds: Set<string> };

/**
 * What the project's dependency and Flex assets account for: the CDN URLs of dependencies the
 * generator loads from a CDN, and the CIDs of IPFS and Arweave Flex assets.
 */
async function readDeclared(
  registry: Contract,
  core: string,
  projectId: number,
  tokenData: any
): Promise<Declared> {
  const declared: Declared = { urlPrefixes: [], storageIds: new Set() };
  const dependencies: string[] = [];
  try {
    dependencies.push(
      await registry.getDependencyNameAndVersionForProject(core, projectId)
    );
  } catch (error) {
    if (!isRevert(error)) throw error;
  }
  for (const asset of tokenData.externalAssetDependencies ?? []) {
    const type = asset.dependency_type;
    const cid: string = asset.cid ?? "";
    if (type === "ART_BLOCKS_DEPENDENCY_REGISTRY" && cid)
      dependencies.push(cid);
    if ((type === "IPFS" || type === "ARWEAVE") && cid) {
      if (/^https?:\/\//i.test(cid)) {
        declared.urlPrefixes.push(cid);
        const id = storageId(cid);
        if (id) declared.storageIds.add(id);
      } else {
        // the first path segment, after any slashes or scheme written in front of the CID
        // (one mainnet asset is stored as "//Qm...")
        const id = cid
          .replace(/^(?:(?:ipfs|ar):\/\/|\/)+(?:ipfs\/)?/i, "")
          .split(/[/?#]/)[0];
        if (id) declared.storageIds.add(id);
      }
    }
  }
  for (const nameAndVersion of dependencies) {
    let key: string;
    try {
      key = ethers.utils.formatBytes32String(nameAndVersion);
    } catch {
      continue; // longer than 31 bytes: not a registry entry
    }
    try {
      const details = await registry.getDependencyDetailsV2(key);
      if (details.preferredCDN) declared.urlPrefixes.push(details.preferredCDN);
      for (let i = 0; i < details.additionalCDNCount; i++) {
        declared.urlPrefixes.push(
          await registry.getDependencyAdditionalCDN(key, i)
        );
      }
    } catch (error) {
      if (!isRevert(error)) throw error;
    }
  }
  return declared;
}

function classify(request: PageRequest, declared: Declared): number {
  const { url } = request;
  if (declared.urlPrefixes.some((prefix) => prefix && url.startsWith(prefix)))
    return 0;
  if (request.websocket) return OFF_CHAIN_CONTENT.LIVE_DATA;
  if (request.method === "POST" && /"jsonrpc"\s*:/.test(request.postData ?? ""))
    return OFF_CHAIN_CONTENT.LIVE_DATA;
  const id = storageId(url);
  if (id) {
    return declared.storageIds.has(id)
      ? 0
      : OFF_CHAIN_CONTENT.UNDECLARED_STORAGE;
  }
  return OFF_CHAIN_CONTENT.WEB_HOSTS;
}

/** Load `html` with the network blocked; return every request the page attempted. */
async function render(
  browser: Browser,
  html: string
): Promise<{ requests: PageRequest[]; error?: string }> {
  const context = await browser.newContext({
    viewport: { width: 512, height: 512 },
  });
  const requests: PageRequest[] = [];
  await context.route("**/*", (route) => {
    const request = route.request();
    // the page's own inlined scripts (the generator writes libraries as data URIs)
    if (/^(data|blob):/i.test(request.url())) return route.continue();
    requests.push({
      url: request.url(),
      method: request.method(),
      postData: request.postData(),
    });
    return route.abort();
  });
  const page = await context.newPage();
  page.on("websocket", (socket) =>
    requests.push({
      url: socket.url(),
      method: "GET",
      postData: null,
      websocket: true,
    })
  );
  // A page that never yields its main thread can stall Playwright's own calls, so the
  // page's run is bounded from outside, and closing it is not waited on for long.
  // A page that has not loaded in time still runs for WAIT_MS, so what it requests late (a
  // p5 preload, for one, runs at load) is still recorded.
  const error = await within(
    (async () => {
      let loadError: string | undefined;
      try {
        await page.setContent(html, {
          waitUntil: "load",
          timeout: LOAD_TIMEOUT_MS,
        });
      } catch (e: any) {
        loadError = String(e?.message ?? e).split("\n")[0];
      }
      await sleep(WAIT_MS);
      return loadError;
    })(),
    LOAD_TIMEOUT_MS + WAIT_MS + 15_000,
    () => "page did not finish in time"
  );
  await within(
    context.close().catch(() => undefined),
    10_000,
    () => undefined
  );
  return { requests: requests.slice(), error };
}

async function projectName(core: string, projectId: number): Promise<string> {
  try {
    const details = await new ethers.Contract(
      core,
      CORE_ABI,
      ethers.provider
    ).projectDetails(projectId);
    return details[0];
  } catch {
    return "";
  }
}

async function scanProject(
  browser: Browser,
  generator: Contract,
  registry: Contract,
  core: string,
  projectId: number
): Promise<ScannedProject> {
  const tokenId = (projectId * 1_000_000).toString();
  const result: ScannedProject = {
    core,
    projectId,
    tokenId,
    name: await projectName(core, projectId),
    status: null,
    requests: [],
    proposed: 0,
  };
  try {
    const status = await generator.getOnChainStatus(core, projectId);
    result.status = [status[0], status[1], status[2]];
  } catch (error) {
    if (!isRevert(error)) throw error;
  }
  let html: string;
  try {
    html = await generator.getTokenHtml(core, tokenId, {
      gasLimit: RENDER_GAS,
    });
  } catch (error) {
    if (!isRevert(error)) throw error;
    result.renderError = String((error as any)?.reason ?? "reverted");
    return result;
  }
  const declared = await readDeclared(
    registry,
    core,
    projectId,
    readTokenData(html)
  );
  const { requests, error } = await render(browser, html);
  if (error) result.pageError = error;
  const seen = new Map<string, number>();
  for (const request of requests) {
    const flag = classify(request, declared);
    if (flag === 0) continue;
    seen.set(request.url, (seen.get(request.url) ?? 0) | flag);
  }
  result.requests = Array.from(seen.entries()).map(([url, flag]) => ({
    url,
    flag,
  }));
  result.proposed = result.requests.reduce((acc, r) => acc | r.flag, 0);
  return result;
}

async function main() {
  const environment = getEnvironment(network.name);
  const label = process.env.SCAN_GENERATOR;
  const target =
    environment.generators.find((g) => g.label === label) ??
    environment.generators[0];
  const registryAddress = await readGeneratorRegistry(target.address);
  const generator = new ethers.Contract(
    target.address,
    GENERATOR_ABI,
    ethers.provider
  );
  const registry = new ethers.Contract(
    registryAddress,
    REGISTRY_ABI,
    ethers.provider
  );

  const file = cachePath(network.name);
  const partialFile = partialPath(network.name);
  const partial = !!process.env.SCAN_ONLY;
  const refresh = process.env.REFRESH_SCAN === "true";
  let scan: Scan;
  if (!partial && fs.existsSync(file) && !refresh) {
    scan = JSON.parse(fs.readFileSync(file, "utf8"));
    console.log(`Using the cached scan from block ${scan.block} (${file}).`);
  } else {
    const resumed: Scan | null =
      !partial && !refresh && fs.existsSync(partialFile)
        ? JSON.parse(fs.readFileSync(partialFile, "utf8"))
        : null;
    const block = resumed?.block ?? (await ethers.provider.getBlockNumber());
    const scanned: ScannedProject[] = resumed?.projects ?? [];
    const done = new Set(scanned.map((p) => projectKey(p.core, p.projectId)));
    const projects = (await listProjects(registry)).filter(
      (p) => !done.has(projectKey(p.core, p.projectId))
    );
    console.log(
      `Rendering ${projects.length} project(s) through ${target.label} generator ${target.address} at block ${block}` +
        (resumed ? `, resuming after ${scanned.length}` : "") +
        "..."
    );
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const total = scanned.length + projects.length;
    for (let i = 0; i < projects.length; i += PAGES) {
      // a fresh browser for every batch, killed afterwards, so a page that hangs cannot
      // hold on to the scan
      const server: BrowserServer = await chromium.launchServer({
        executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
        args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
      });
      const browser = await chromium.connect(server.wsEndpoint());
      try {
        scanned.push(
          ...(await Promise.all(
            projects.slice(i, i + PAGES).map(({ core, projectId }) =>
              within(
                scanProject(browser, generator, registry, core, projectId),
                PROJECT_TIMEOUT_MS,
                () => ({
                  core,
                  projectId,
                  tokenId: (projectId * 1_000_000).toString(),
                  name: "",
                  status: null,
                  pageError: "project did not finish in time",
                  requests: [],
                  proposed: 0,
                })
              )
            )
          ))
        );
      } finally {
        await within(
          browser.close().catch(() => undefined),
          10_000,
          () => undefined
        );
        await server.kill().catch(() => undefined);
      }
      if (!partial) {
        fs.writeFileSync(
          partialFile,
          JSON.stringify({
            network: network.name,
            generator: target.address,
            registry: registryAddress,
            block,
            projects: scanned,
          })
        );
      }
      console.log(`${scanned.length}/${total}`);
    }
    scan = {
      network: network.name,
      generator: target.address,
      registry: registryAddress,
      block,
      projects: scanned,
    };
    if (!partial) {
      fs.writeFileSync(file, JSON.stringify(scan, null, 2));
      fs.rmSync(partialFile, { force: true });
      console.log(`Wrote ${file}`);
    } else if (fs.existsSync(file)) {
      // replace these projects' entries in the cached scan, and report on all of it
      const cached: Scan = JSON.parse(fs.readFileSync(file, "utf8"));
      const fresh = new Map(
        scanned.map((p) => [
          projectKey(p.core, p.projectId),
          { ...p, block } as ScannedProject,
        ])
      );
      const projects = cached.projects.map(
        (p) => fresh.get(projectKey(p.core, p.projectId)) ?? p
      );
      const known = new Set(
        cached.projects.map((p) => projectKey(p.core, p.projectId))
      );
      fresh.forEach((p, key) => {
        if (!known.has(key)) projects.push(p);
      });
      scan = { ...cached, projects };
      fs.writeFileSync(file, JSON.stringify(scan, null, 2));
      console.log(
        `Replaced ${fresh.size} project(s) in ${file} (scanned at block ${block}).`
      );
    }
  }

  report(scan);
}

function report(scan: Scan) {
  const reviewed = new Map(
    (REVIEWED_OFF_CHAIN_CONTENT[scan.network] ?? []).map((entry) => [
      projectKey(entry.core, entry.projectId),
      entry,
    ])
  );
  const found = scan.projects.filter((p) => p.proposed !== 0);
  console.log(
    `\n${found.length} of ${scan.projects.length} rendered project(s) load content the status cannot see:`
  );
  for (const p of found) {
    const hosts = Array.from(
      new Set(
        p.requests.map((r) => {
          try {
            return new URL(r.url).host;
          } catch {
            return r.url.slice(0, 40);
          }
        })
      )
    );
    console.log(
      `  ${p.core}-${p.projectId} ${p.name || "(no name)"}: ${describeOffChainContent(p.proposed)} (${p.proposed}) via ${hosts.join(", ")}`
    );
  }
  const unrendered = scan.projects.filter((p) => p.renderError);
  if (unrendered.length) {
    console.log(
      `\n${unrendered.length} project(s) the generator could not render (not scanned): ` +
        unrendered.map((p) => `${p.core}-${p.projectId}`).join(", ")
    );
  }
  const incomplete = scan.projects.filter((p) => p.pageError);
  if (incomplete.length) {
    console.log(
      `\n${incomplete.length} page(s) did not load in time, so later requests may be missing; ` +
        `rescan them with SCAN_ONLY, fewer SCAN_PAGES and a longer SCAN_LOAD_TIMEOUT_MS:`
    );
    for (const p of incomplete) {
      console.log(
        `  ${p.core}-${p.projectId} ${p.name || "(no name)"}: ${p.pageError}`
      );
    }
  }

  console.log("\nAgainst the reviewed list in config.ts:");
  let differences = 0;
  const scannedKeys = new Set<string>();
  for (const p of scan.projects) {
    const key = projectKey(p.core, p.projectId);
    scannedKeys.add(key);
    const entry = reviewed.get(key);
    const listed = entry?.offChainContent ?? 0;
    // a review that settled on another value than the scan's stays settled while the scan
    // proposes what it proposed then
    const settled =
      entry?.scanned !== undefined && entry.scanned === p.proposed;
    if (listed !== p.proposed && !p.renderError && !settled) {
      differences++;
      console.log(
        `  ${key} ${p.name || entry?.name || ""}: reviewed ${listed} (${describeOffChainContent(listed)}), scan proposes ${p.proposed} (${describeOffChainContent(p.proposed)})`
      );
    }
  }
  reviewed.forEach((entry, key) => {
    if (!scannedKeys.has(key)) {
      differences++;
      console.log(`  ${key} ${entry.name}: reviewed, but not in this scan`);
    }
  });

  if (!differences) console.log("  no differences");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
