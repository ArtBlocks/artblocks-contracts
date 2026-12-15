// SPDX-License-Identifier: LGPL-3.0-only
// Created By: Art Blocks Inc.

/**
 * Finds projects whose declared script type is not a registered dependency.
 *
 * A core contract stores whatever string a project was configured with, and
 * engine partners set that field themselves, so it is not guaranteed to name a
 * dependency the registry knows about. Mainnet has `js@undefined`, `js@n/a` and
 * `js@` alongside the `js@na` they all mean.
 *
 * This matters because rendering is registry-driven: a string with no record
 * behind it gets the defaults. The pre-upgrade generator matched on the name
 * before the `@`, so those projects received a canvas; the upgraded generator has
 * nothing to read and would not. The fix is data — see `deriveDependencyOverride`
 * — but it can only be applied to projects that have first been found.
 *
 * The scan walks every project on every supported core, which is slow enough to
 * cache. Set `REFRESH_SCAN=true` to discard the cache.
 */

import { ethers } from "hardhat";
import fs from "fs";
import path from "path";

const CACHE_DIR = path.resolve(
  __dirname,
  "..",
  "..",
  "deployments",
  "generator",
  "rollout-baselines"
);

const CONCURRENCY = 50;
/** Engine cores number their projects from a large offset, so walks are bounded. */
const MAX_PROJECTS_PER_CORE = 3000;

const REGISTRY_ABI = [
  "function getDependencyNamesAndVersions() view returns (string[])",
  "function getSupportedCoreContracts() view returns (address[])",
  "function getDependencyNameAndVersionForProject(address, uint256) view returns (string)",
];

const CORE_ABI = [
  "function nextProjectId() view returns (uint256)",
  "function startingProjectId() view returns (uint256)",
];

export type UnregisteredProject = {
  /**
   * The string the project declares, which no dependency record matches. Empty
   * when the project declares nothing or its script type cannot be read.
   */
  declared: string;
  /**
   * True when resolving the project's script type reverts, as it does on a
   * pre-V3 core for a project with no override.
   */
  unreadable?: boolean;
  core: string;
  projectId: number;
};

/**
 * Whether `error` is a contract revert, as opposed to a failure to reach the
 * node: a timeout, a rate limit or a dropped connection. Only a revert says
 * something about the contract. Any other error must stop the run; treated as a
 * revert, a transient failure would be recorded (and cached) as an unreadable
 * project, or skip a core.
 * @dev ethers 5 reports both as CALL_EXCEPTION. When the node's error carries
 * revert data (even "0x"), ethers decodes it and attaches nothing. When it does
 * not, ethers reports "missing revert data in call exception" with the node's
 * error attached as `error`. That happens for a provider failure, and also for
 * a revert without data on a node that omits the field. The attached error
 * mentions a revert only in the second case, the test ethers itself applies.
 */
export function isRevert(error: unknown): boolean {
  const e = error as { code?: unknown; error?: unknown } | null;
  if (e?.code !== "CALL_EXCEPTION") return false;
  return e.error === undefined || mentionsRevert(e.error);
}

/** Whether a node's error, or any error or JSON body nested in it, reports a revert. */
function mentionsRevert(value: unknown, depth = 0): boolean {
  if (value == null || depth > 8) return false;
  if (typeof value === "string") {
    try {
      return mentionsRevert(JSON.parse(value), depth + 1);
    } catch {
      return false;
    }
  }
  if (typeof value !== "object") return false;
  const { message } = value as { message?: unknown };
  if (typeof message === "string" && /revert/i.test(message)) return true;
  return Object.values(value).some((v) => mentionsRevert(v, depth + 1));
}

/** The registry's revert for a project with no override whose core cannot be read. */
const UNREADABLE_REASON =
  "Contract does not implement projectScriptDetails and has no override set.";

/**
 * Whether `error` is the registry reporting that a project has no override and
 * its script type cannot be read from its core.
 */
export function isUnreadable(error: unknown): boolean {
  return (
    isRevert(error) &&
    (error as { reason?: unknown }).reason === UNREADABLE_REASON
  );
}

function cachePath(networkName: string): string {
  // @dev v2: earlier scans dropped projects that declare nothing or cannot be
  // read, so a cache written by them would hide exactly those projects.
  return path.join(CACHE_DIR, `${networkName}-unregistered-v2.json`);
}

/**
 * Within one process the answer cannot change, and a script may ask more than
 * once — the plan needs it and so does the report. Without this, `REFRESH_SCAN`
 * would repeat a three-minute walk for every caller.
 */
const memo = new Map<string, Promise<UnregisteredProject[]>>();

async function inBatches<T, R>(
  items: T[],
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    results.push(
      ...(await Promise.all(items.slice(i, i + CONCURRENCY).map(worker)))
    );
  }
  return results;
}

export function findUnregisteredProjects(
  networkName: string,
  registryAddress: string
): Promise<UnregisteredProject[]> {
  const key = `${networkName}:${registryAddress}`;
  const inFlight = memo.get(key);
  if (inFlight) return inFlight;

  const scan = scanUnregisteredProjects(networkName, registryAddress);
  memo.set(key, scan);
  return scan;
}

async function scanUnregisteredProjects(
  networkName: string,
  registryAddress: string
): Promise<UnregisteredProject[]> {
  const file = cachePath(networkName);
  if (fs.existsSync(file) && process.env.REFRESH_SCAN !== "true") {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  }

  const registry = new ethers.Contract(
    registryAddress,
    REGISTRY_ABI,
    ethers.provider
  );
  const registered = new Set<string>(
    await registry.getDependencyNamesAndVersions()
  );
  const cores: string[] = await registry.getSupportedCoreContracts();
  console.log(
    `Scanning ${cores.length} supported core(s) for unregistered script types...`
  );

  const found: UnregisteredProject[] = [];

  for (const core of cores) {
    const coreContract = new ethers.Contract(core, CORE_ABI, ethers.provider);
    let next: number;
    try {
      next = (await coreContract.nextProjectId()).toNumber();
    } catch (error) {
      if (!isRevert(error)) throw error;
      continue; // core without the getter
    }
    let start = 0;
    try {
      start = (await coreContract.startingProjectId()).toNumber();
    } catch (error) {
      if (!isRevert(error)) throw error;
      start = 0; // flagship cores number from zero
    }

    const count = Math.min(Math.max(0, next - start), MAX_PROJECTS_PER_CORE);
    const declared = await inBatches(
      Array.from({ length: count }, (_, i) => start + i),
      async (projectId) => {
        try {
          return {
            projectId,
            dependency: (await registry.getDependencyNameAndVersionForProject(
              core,
              projectId
            )) as string,
            unreadable: false,
          };
        } catch (error) {
          if (!isRevert(error)) throw error;
          return { projectId, dependency: "", unreadable: true };
        }
      }
    );

    // An empty or unreadable script type is kept rather than skipped. Neither
    // names a dependency: an empty one renders with the defaults and is reported
    // as not fully on chain, and an unreadable one cannot be rendered at all.
    for (const entry of declared) {
      if (registered.has(entry.dependency)) continue;
      found.push({
        declared: entry.dependency,
        ...(entry.unreadable ? { unreadable: true } : {}),
        core: ethers.utils.getAddress(core),
        projectId: entry.projectId,
      });
    }
  }

  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(found, null, 2) + "\n");
  console.log(
    `Found ${found.length} project(s) declaring an unregistered script type; ` +
      `cached in ${path.relative(process.cwd(), file)}`
  );
  return found;
}

/** How a scan result is labelled in reports. */
export function describeDeclared(project: UnregisteredProject): string {
  if (project.declared) return project.declared;
  return project.unreadable ? "(unreadable)" : "(empty)";
}

/** Groups a scan by the declared string, for reporting. */
export function groupByDeclared(
  projects: UnregisteredProject[]
): Map<string, UnregisteredProject[]> {
  const grouped = new Map<string, UnregisteredProject[]>();
  for (const project of projects) {
    const label = describeDeclared(project);
    const list = grouped.get(label) ?? [];
    list.push(project);
    grouped.set(label, list);
  }
  return grouped;
}
