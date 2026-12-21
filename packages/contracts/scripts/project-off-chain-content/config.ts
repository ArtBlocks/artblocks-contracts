// SPDX-License-Identifier: LGPL-3.0-only
// Created By: Art Blocks Inc.

/**
 * The reviewed list of projects that load content from off chain when their token renders,
 * beyond what `getOnChainStatus` can see in their dependency and Flex assets.
 *
 * `scan.ts` proposes values; a person reviews them and records the result here; `plan.ts`
 * turns the difference between this list and the registry into `updateProjectOffChainContent`
 * calls. A project that is not listed is recorded as loading nothing (zero).
 */

/** Flags of `DependencyRegistryV0.getProjectOffChainContent`. */
export const OFF_CHAIN_CONTENT = {
  /** IPFS or Arweave content the project does not declare as Flex assets. */
  UNDECLARED_STORAGE: 1,
  /** Content from other web hosts, such as a CDN or the artist's own server. */
  WEB_HOSTS: 2,
  /** Live data, such as blockchain state or an API, read by design. */
  LIVE_DATA: 4,
} as const;

export const ALL_OFF_CHAIN_CONTENT_FLAGS =
  OFF_CHAIN_CONTENT.UNDECLARED_STORAGE |
  OFF_CHAIN_CONTENT.WEB_HOSTS |
  OFF_CHAIN_CONTENT.LIVE_DATA;

/** A readable form of a flag set, e.g. "undeclared IPFS/Arweave + web hosts". */
export function describeOffChainContent(value: number): string {
  if (value === 0) return "none";
  const parts: string[] = [];
  if (value & OFF_CHAIN_CONTENT.UNDECLARED_STORAGE)
    parts.push("undeclared IPFS/Arweave");
  if (value & OFF_CHAIN_CONTENT.WEB_HOSTS) parts.push("web hosts");
  if (value & OFF_CHAIN_CONTENT.LIVE_DATA) parts.push("live data");
  return parts.join(" + ");
}

export type ReviewedOffChainContent = {
  core: string;
  projectId: number;
  /** Project name, for review and log output only. */
  name: string;
  offChainContent: number;
  /** What the project loads, as found by the scan and confirmed in review. */
  note: string;
};

export const REVIEWED_OFF_CHAIN_CONTENT: Record<
  string,
  ReviewedOffChainContent[]
> = {
  mainnet: [],
  sepolia: [],
};

export function projectKey(core: string, projectId: number): string {
  return `${core.toLowerCase()}-${projectId}`;
}
