// SPDX-License-Identifier: LGPL-3.0-only
// Created By: Art Blocks Inc.

/**
 * Plans the `updateProjectOffChainContent` calls that make the registry match the reviewed
 * list in `config.ts`, simulates each one as the registry's superAdmin, and writes a Safe
 * Transaction Builder batch for them.
 *
 * Projects to clear are found through the latest scan (`scan.ts`): a project in the scan that
 * the list no longer names is set back to zero if the registry still records a value for it.
 * Without a scan, only listed projects are compared.
 *
 * When there is nothing to change, the script verifies instead: every generator that reads
 * the registry reports each listed project's value as `getOnChainStatus`'s fourth field.
 *
 * Usage:
 *   npx hardhat run scripts/project-off-chain-content/plan.ts --network mainnet
 */

import { ethers, network } from "hardhat";
import fs from "fs";
import path from "path";
import { getEnvironment } from "../registry-driven-rendering/config";
import {
  describeSigner,
  readGeneratorRegistry,
  readRegistryAdmin,
} from "../registry-driven-rendering/topology";
import { isRevert } from "../registry-driven-rendering/unregistered";
import { ethCallOrThrow } from "../generator-upgrade/eth-call";
import {
  SafeContractMethod,
  SafeTransaction,
  buildSafeBatch,
} from "../generator-upgrade/safe-tx-builder";
import {
  ALL_OFF_CHAIN_CONTENT_FLAGS,
  REVIEWED_OFF_CHAIN_CONTENT,
  describeOffChainContent,
  projectKey,
} from "./config";

const ROOT = path.resolve(__dirname, "..", "..");
const OUTPUT_DIR = path.join(ROOT, "deployments", "generator", "safe-txs");
const SCAN_DIR = path.join(
  ROOT,
  "deployments",
  "generator",
  "rollout-baselines"
);
const READ_CONCURRENCY = 8;

const REGISTRY_ABI = [
  "function getProjectOffChainContent(address, uint256) view returns (uint8)",
  "function updateProjectOffChainContent(address contractAddress, uint256 projectId, uint8 offChainContent)",
];
const GENERATOR_ABI = [
  "function getOnChainStatus(address, uint256) view returns (bool dependencyFullyOnChain, bool injectsDecentralizedStorageNetworkAssets, bool hasOffChainFlexDepRegDependencies, uint8 offChainContent)",
];

const UPDATE_METHOD: SafeContractMethod = {
  inputs: [
    { name: "contractAddress", type: "address", internalType: "address" },
    { name: "projectId", type: "uint256", internalType: "uint256" },
    { name: "offChainContent", type: "uint8", internalType: "uint8" },
  ],
  name: "updateProjectOffChainContent",
  payable: false,
};

type Target = {
  core: string;
  projectId: number;
  name: string;
  value: number;
};

async function inBatches<T, R>(
  items: T[],
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += READ_CONCURRENCY) {
    results.push(
      ...(await Promise.all(items.slice(i, i + READ_CONCURRENCY).map(worker)))
    );
  }
  return results;
}

/** The reviewed list for this network, checked for duplicates and unknown flags. */
function readReviewed(networkName: string): Target[] {
  const targets: Target[] = [];
  const keys = new Set<string>();
  for (const entry of REVIEWED_OFF_CHAIN_CONTENT[networkName] ?? []) {
    const key = projectKey(entry.core, entry.projectId);
    if (keys.has(key)) throw new Error(`${key} is listed twice in config.ts`);
    keys.add(key);
    const value = entry.offChainContent;
    for (const [field, flags] of [
      ["offChainContent", value],
      ["scanned", entry.scanned ?? 0],
    ] as const) {
      if (
        !Number.isInteger(flags) ||
        flags < 0 ||
        flags & ~ALL_OFF_CHAIN_CONTENT_FLAGS
      ) {
        throw new Error(
          `${key} (${entry.name}) has ${field} ${flags}: use flags 0-7`
        );
      }
    }
    targets.push({
      core: ethers.utils.getAddress(entry.core),
      projectId: entry.projectId,
      name: entry.name,
      value,
    });
  }
  return targets;
}

/** Every project of the latest scan, so a project removed from the list can be cleared. */
function readScannedProjects(
  networkName: string
): { core: string; projectId: number; name: string }[] | null {
  const file = path.join(
    SCAN_DIR,
    `${networkName}-off-chain-content-scan.json`
  );
  if (!fs.existsSync(file)) return null;
  const scan = JSON.parse(fs.readFileSync(file, "utf8"));
  console.log(
    `Using the scan from block ${scan.block} to find projects to clear.`
  );
  return scan.projects;
}

async function main() {
  const environment = getEnvironment(network.name);
  const { chainId } = await ethers.provider.getNetwork();
  if (chainId !== environment.chainId) {
    throw new Error(
      `Connected to chain ${chainId}, expected ${environment.chainId}`
    );
  }

  const reviewed = readReviewed(network.name);
  const scanned = readScannedProjects(network.name);
  if (!scanned) {
    console.log(
      "No scan found: comparing listed projects only, so a project removed from the list is not cleared. Run scan.ts first to include them."
    );
  }

  const byRegistry = new Map<string, string[]>();
  for (const generator of environment.generators) {
    const registry = await readGeneratorRegistry(generator.address);
    byRegistry.set(registry, [
      ...(byRegistry.get(registry) ?? []),
      generator.address,
    ]);
  }

  for (const registryAddress of Array.from(byRegistry.keys())) {
    const generators = byRegistry.get(registryAddress) as string[];
    const registry = new ethers.Contract(
      registryAddress,
      REGISTRY_ABI,
      ethers.provider
    );
    try {
      await registry.getProjectOffChainContent(ethers.constants.AddressZero, 0);
    } catch (error) {
      if (!isRevert(error)) throw error;
      throw new Error(
        `Registry ${registryAddress} has no getProjectOffChainContent. Upgrade it first.`
      );
    }

    const targets = new Map<string, Target>();
    for (const target of reviewed) {
      targets.set(projectKey(target.core, target.projectId), target);
    }
    for (const project of scanned ?? []) {
      const key = projectKey(project.core, project.projectId);
      if (!targets.has(key)) {
        targets.set(key, {
          core: ethers.utils.getAddress(project.core),
          projectId: project.projectId,
          name: project.name,
          value: 0,
        });
      }
    }

    const compared = await inBatches(
      Array.from(targets.values()),
      async (target) => ({
        target,
        current: (await registry.getProjectOffChainContent(
          target.core,
          target.projectId
        )) as number,
      })
    );
    const changes = compared.filter(
      ({ target, current }) => target.value !== current
    );

    const admin = await readRegistryAdmin(registryAddress);
    const signer = describeSigner(
      admin.superAdmin,
      admin.superAdminIsContract,
      admin.superAdminSafe
    );
    console.log(
      `\nRegistry ${registryAddress}, read by ${generators.join(", ")}; superAdmin ${signer}`
    );
    console.log(
      `${reviewed.length} project(s) listed; ${compared.length} compared; ${changes.length} to change.`
    );

    if (changes.length === 0) {
      await verify(generators, reviewed);
      continue;
    }

    const transactions: SafeTransaction[] = [];
    for (const { target, current } of changes) {
      const data = registry.interface.encodeFunctionData(
        "updateProjectOffChainContent",
        [target.core, target.projectId, target.value]
      );
      await ethCallOrThrow({
        from: admin.superAdmin,
        to: registryAddress,
        data,
      });
      console.log(
        `  ${target.core}-${target.projectId} ${target.name}: ${current} (${describeOffChainContent(current)}) -> ${target.value} (${describeOffChainContent(target.value)})`
      );
      transactions.push({
        to: registryAddress,
        value: "0",
        data: null,
        contractMethod: UPDATE_METHOD,
        contractInputsValues: {
          contractAddress: target.core,
          projectId: target.projectId.toString(),
          offChainContent: target.value.toString(),
        },
      });
    }

    const batch = buildSafeBatch({
      chainId: environment.chainId,
      safeAddress: admin.superAdmin,
      name: `Record project off-chain content (${network.name})`,
      description: `${transactions.length} updateProjectOffChainContent call(s) on the dependency registry ${registryAddress}, from the reviewed list in scripts/project-off-chain-content/config.ts.`,
      transactions,
    });
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    const file = path.join(
      OUTPUT_DIR,
      `${network.name}-${registryAddress.slice(0, 10)}-project-off-chain-content.json`
    );
    fs.writeFileSync(file, JSON.stringify(batch, null, 2));
    console.log(
      `\nEvery call simulated successfully from ${admin.superAdmin}. Batch: ${file}`
    );
    if (!admin.superAdminSafe) {
      console.log(
        "The superAdmin is not a Safe: send the calls above from it directly."
      );
    }
  }
}

/** Every generator reports each listed project's value in getOnChainStatus. */
async function verify(generators: string[], reviewed: Target[]) {
  let failures = 0;
  for (const address of generators) {
    const generator = new ethers.Contract(
      address,
      GENERATOR_ABI,
      ethers.provider
    );
    const results = await inBatches(reviewed, async (target) => {
      try {
        const status = await generator.getOnChainStatus(
          target.core,
          target.projectId
        );
        return { target, reported: status.offChainContent as number };
      } catch (error) {
        if (!isRevert(error)) throw error;
        return { target, reported: null };
      }
    });
    for (const { target, reported } of results) {
      if (reported !== target.value) {
        failures++;
        console.log(
          `  FAIL ${address}: ${target.core}-${target.projectId} ${target.name} reports ${reported}, expected ${target.value}`
        );
      }
    }
  }
  console.log(
    failures
      ? `VERIFY FAILED: ${failures} mismatch(es).`
      : `Nothing to change. Verified: ${generators.length} generator(s) report every listed project's value.`
  );
  if (failures) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
