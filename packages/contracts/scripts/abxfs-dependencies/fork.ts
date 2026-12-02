// SPDX-License-Identifier: LGPL-3.0-only
// Created By: Art Blocks Inc.

/**
 * Helpers shared by the fork rehearsals (fork-verify.ts, fork-compare-generators.ts). Everything
 * runs on the in-process hardhat network, forked from FORK_RPC_URL; nothing is sent to any real
 * network.
 */

import { ethers, network } from "hardhat";
import fs from "fs";
import {
  RolloutEnvironment,
  getEnvironment,
} from "../registry-driven-rendering/config";
import { readRegistryAdmin } from "../registry-driven-rendering/topology";
import { ABXFS_FILE_DATA_READER } from "./config";
import { planAbxfsFileCalls } from "./plan";
import { planUpgradeBatch } from "./upgrade-batch";

export const KEYLESS_CREATE2_DEPLOYER =
  "0x4e59b44847b379578588920cA78FbF26c0B4956C";
export const FILE_DATA_READER_SALT = ethers.utils.id("abx-fs/file-data-reader");
export const CALL_GAS = 2_000_000_000;
export const EXECUTION_CAP = 16_777_216; // 2^24, EIP-7825 / EIP-8037

/**
 * Forks FORK_NETWORK (default mainnet) from FORK_RPC_URL at FORK_BLOCK (default: five blocks
 * behind its head) into the in-process hardhat network, and raises the block gas limit so views
 * can run with CALL_GAS.
 */
export async function forkNetwork(): Promise<{
  networkName: string;
  environment: RolloutEnvironment;
  forkBlock: number;
}> {
  const networkName = process.env.FORK_NETWORK ?? "mainnet";
  const forkUrl = process.env.FORK_RPC_URL;
  if (!forkUrl) throw new Error(`Set FORK_RPC_URL to a ${networkName} RPC.`);
  if (network.name !== "hardhat")
    throw new Error("Run on the in-process hardhat network.");
  const environment = getEnvironment(networkName);
  const remote = new ethers.providers.JsonRpcProvider(forkUrl);
  if ((await remote.getNetwork()).chainId !== environment.chainId) {
    throw new Error(`FORK_RPC_URL is not ${networkName}`);
  }
  const forkBlock = process.env.FORK_BLOCK
    ? Number(process.env.FORK_BLOCK)
    : (await remote.getBlockNumber()) - 5;
  await network.provider.request({
    method: "hardhat_reset",
    params: [{ forking: { jsonRpcUrl: forkUrl, blockNumber: forkBlock } }],
  });
  await network.provider.send("evm_setBlockGasLimit", [
    ethers.utils.hexValue(CALL_GAS),
  ]);
  return { networkName, environment, forkBlock };
}

export async function impersonate(address: string) {
  await network.provider.request({
    method: "hardhat_impersonateAccount",
    params: [address],
  });
  await network.provider.send("hardhat_setBalance", [
    address,
    "0x56BC75E2D63100000",
  ]);
  return ethers.provider.getSigner(address);
}

/** Deploys the canonical FileDataReader on the fork if the network does not have it yet. */
export async function ensureFileDataReader() {
  if ((await ethers.provider.getCode(ABXFS_FILE_DATA_READER)) !== "0x") {
    console.log(
      `   FileDataReader already deployed at ${ABXFS_FILE_DATA_READER}`
    );
    return;
  }
  const initcodePath = process.env.FILE_DATA_READER_INITCODE;
  if (!initcodePath) {
    throw new Error(
      `No FileDataReader at ${ABXFS_FILE_DATA_READER} on this network: set FILE_DATA_READER_INITCODE ` +
        `to a file holding its init code (creation code with constructor arguments, hex) to deploy it on the fork.`
    );
  }
  const initcode = fs.readFileSync(initcodePath, "utf8").trim();
  const predicted = ethers.utils.getCreate2Address(
    KEYLESS_CREATE2_DEPLOYER,
    FILE_DATA_READER_SALT,
    ethers.utils.keccak256(initcode)
  );
  if (predicted !== ethers.utils.getAddress(ABXFS_FILE_DATA_READER)) {
    throw new Error(
      `That init code lands at ${predicted}, not the canonical ${ABXFS_FILE_DATA_READER}.`
    );
  }
  const [funder] = await ethers.getSigners();
  await (
    await funder.sendTransaction({
      to: KEYLESS_CREATE2_DEPLOYER,
      data: ethers.utils.hexConcat([FILE_DATA_READER_SALT, initcode]),
      gasLimit: 15_000_000,
    })
  ).wait();
  if ((await ethers.provider.getCode(ABXFS_FILE_DATA_READER)) === "0x") {
    throw new Error("FileDataReader deployment failed");
  }
  console.log(
    `   deployed FileDataReader at ${ABXFS_FILE_DATA_READER} through the keyless deployer`
  );
}

/**
 * Runs both rollout steps on the fork, as fork-verify.ts does without its checks in between:
 * step 1 (every registry and generator proxy upgraded to freshly deployed implementations of
 * this build, from the real ProxyAdmin owner) and step 2 (the planned superAdmin calls).
 * @return The generator implementation the proxies now run.
 */
export async function rollOut(
  environment: RolloutEnvironment,
  networkName: string,
  registries: string[]
): Promise<string> {
  const registryImpl = await (
    await ethers.getContractFactory("DependencyRegistryV0")
  ).deploy();
  const generatorImpl = await (
    await ethers.getContractFactory("GenArt721GeneratorV0")
  ).deploy();
  const upgradePlan = await planUpgradeBatch(environment, {
    registry: registryImpl.address,
    generator: generatorImpl.address,
  });
  const owner = await impersonate(upgradePlan.owner.owner);
  for (const u of upgradePlan.upgrades) {
    await (
      await owner.sendTransaction({ to: upgradePlan.proxyAdmin, data: u.data })
    ).wait();
    console.log(`   upgraded ${u.label}`);
  }
  for (const registry of registries) {
    const { superAdmin } = await readRegistryAdmin(registry);
    const signer = await impersonate(superAdmin);
    const calls = await planAbxfsFileCalls(
      networkName,
      registry,
      superAdmin,
      () => {}
    );
    for (const call of calls) {
      await (
        await signer.sendTransaction({ to: call.to, data: call.data })
      ).wait();
    }
    console.log(`   sent ${calls.length} step 2 call(s) for ${registry}`);
  }
  return generatorImpl.address;
}
