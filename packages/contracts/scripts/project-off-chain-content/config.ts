// SPDX-License-Identifier: LGPL-3.0-only
// Created By: Art Blocks Inc.

/**
 * The reviewed list of projects that load content from off chain when their token renders,
 * beyond what `getOnChainStatus` can see in their dependency and Flex assets.
 *
 * `scan.ts` proposes values; a person reviews them and records the result here; `plan.ts`
 * turns the difference between this list and the registry into `updateProjectOffChainContent`
 * calls. A project that is not listed is recorded as loading nothing (zero). A project the
 * review cleared despite the scan's proposal is listed with zero, so the decision and its
 * reason stay on record.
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
  /**
   * The scan's proposal at review, when the reviewed value differs from it: an API read over
   * GET, a request made only after a click, or a fallback the page never reaches while its
   * declared content loads. `scan.ts` reports the project again only if its proposal changes.
   */
  scanned?: number;
  /** What the project loads, as found by the scan and confirmed in review. */
  note: string;
};

export const REVIEWED_OFF_CHAIN_CONTENT: Record<
  string,
  ReviewedOffChainContent[]
> = {
  // Reviewed from the scan of all 974 mainnet projects at block 26,680,862 (December 2026).
  mainnet: [
    {
      core: "0x8cDBd7010Bd197848e95C1FD7F6E870AaC9b0d3C",
      projectId: 7,
      name: "Intervals",
      offChainContent: 1,
      note: "Loads a file from Arweave that is not a Flex asset.",
    },
    {
      core: "0x959d2F3cAF19d20BDBb4e0A4f21cA8A815EDDF65",
      projectId: 0,
      name: "ABCs",
      offChainContent: 1,
      note: "Loads its images from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x959d2F3cAF19d20BDBb4e0A4f21cA8A815EDDF65",
      projectId: 1,
      name: "Tur",
      offChainContent: 1,
      note: "Loads its images from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x959d2F3cAF19d20BDBb4e0A4f21cA8A815EDDF65",
      projectId: 2,
      name: "PRIMAL",
      offChainContent: 1,
      note: "Loads its images from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x9F79e46A309f804Aa4B7B53a1F72c69137427794",
      projectId: 13,
      name: "Whispers of Knowledge",
      offChainContent: 1,
      note: "Loads its images from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x96A83b48dE94E130Cf2AA81b28391c28EE33d253",
      projectId: 6,
      name: "Moments - Curated Edition",
      offChainContent: 0,
      scanned: 2,
      note: "Loads its image from its Flex asset; the artist's server is a last fallback, reached only when two IPFS gateways fail.",
    },
    {
      core: "0x000000412217F67742376769695498074f007b97",
      projectId: 2,
      name: "coralCaladan++",
      offChainContent: 1,
      note: "Loads a file from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x000000412217F67742376769695498074f007b97",
      projectId: 3,
      name: "A Staircase Home",
      offChainContent: 1,
      note: "Loads a file from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x000000412217F67742376769695498074f007b97",
      projectId: 4,
      name: "Patches",
      offChainContent: 1,
      note: "Loads a file from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x000000d1dc20aF3f7746dC61a4718eDCe700cED8",
      projectId: 2026,
      name: "Moo, Milk, Marfa - Moo",
      offChainContent: 1,
      note: "Loads files from IPFS by CIDs that are not Flex assets.",
    },
    {
      core: "0x000000d1dc20aF3f7746dC61a4718eDCe700cED8",
      projectId: 2027,
      name: "Moo, Milk, Marfa - Milk",
      offChainContent: 1,
      note: "Loads files from IPFS by CIDs that are not Flex assets.",
    },
    {
      core: "0x000000d1dc20aF3f7746dC61a4718eDCe700cED8",
      projectId: 2028,
      name: "Moo, Milk, Marfa - Skinning",
      offChainContent: 1,
      note: "Loads files from IPFS by CIDs that are not Flex assets.",
    },
    {
      core: "0x0000B52017e1eC58F64171B6001518C07a9AeC00",
      projectId: 1,
      name: "GAMERS",
      offChainContent: 6,
      scanned: 2,
      note: "Loads ethers.js from jsDelivr; once played, it signs in, starts games and posts scores through the project's own server.",
    },
    {
      core: "0x32D4BE5eE74376e08038d652d4dc26E62C67F436",
      projectId: 16,
      name: "Generative Couture",
      offChainContent: 2,
      note: "Loads its main script from the artist's server.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 1,
      name: "Spongenuity's Portrait Lab",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 2,
      name: "paracosm",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 3,
      name: "Cenotaphs",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 4,
      name: "Kogei Kats: Komedians N’ Katpanions",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 5,
      name: "Minnesang",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 6,
      name: "Source",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 7,
      name: "INFINITE | 無限",
      offChainContent: 1,
      note: "Loads onnxruntime from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 9,
      name: "CIVICS",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 10,
      name: "人工アイ像",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 11,
      name: "Time after vessels",
      offChainContent: 1,
      note: "Loads seedrandom from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 12,
      name: "Metabolic Metropolis",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 13,
      name: "Neural Fad",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 15,
      name: "Inhabitants",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 17,
      name: "Ancient Automata",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 18,
      name: "Unseen Flora",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 19,
      name: "Materia Moda",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 20,
      name: "Paperwork",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 21,
      name: "ni aqui ni allá",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x7c3Ea2b7B3beFA1115aB51c09F0C9f245C500B18",
      projectId: 22,
      name: "Techno-Animism",
      offChainContent: 1,
      note: "Loads its files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0xa7d8d9ef8D8Ce8992Df33D8b8CF4Aebabd5bD270",
      projectId: 145,
      name: "Beatboxes",
      offChainContent: 2,
      note: "A-Frame's hand controls load their models from cdn.aframe.io.",
    },
    {
      core: "0x000000DAb303a194b3F55d4702B24740ad5a2F00",
      projectId: 0,
      name: "Overture",
      offChainContent: 2,
      note: "Loads a Unity WebGL build from the project's own web host.",
    },
    {
      core: "0x0000000222D40f1aE80791fdC42fa6eb5dA6f80B",
      projectId: 3,
      name: "LIFT (together)",
      offChainContent: 4,
      note: "Reads Ethereum state from public RPC endpoints.",
    },
    {
      core: "0x000000B394cac6057D87Df835bea27844b3E2828",
      projectId: 0,
      name: "Transformations du Champ",
      offChainContent: 2,
      note: "Loads Tone.js from cdnjs.",
    },
    {
      core: "0xAbaBabABAb20053426aD1C782de9ea8444358070",
      projectId: 5,
      name: "send/receive",
      offChainContent: 4,
      scanned: 6,
      note: "Reads Ethereum state over RPC and token data from the Art Blocks API.",
    },
  ],
  // Reviewed from the scan of all 555 Sepolia projects at block 12,385,554 (December 2026).
  sepolia: [
    {
      core: "0xd9F14781F6cBA1F4FFB0743BcFd5fC860d1da847",
      projectId: 32,
      name: "Number TEST",
      offChainContent: 2,
      note: "Loads a JSON file from GitHub.",
    },
    {
      core: "0xd9F14781F6cBA1F4FFB0743BcFd5fC860d1da847",
      projectId: 45,
      name: "Fractal Symphony",
      offChainContent: 2,
      note: "Loads a web font from Google Fonts.",
    },
    {
      core: "0xd9F14781F6cBA1F4FFB0743BcFd5fC860d1da847",
      projectId: 107,
      name: "0xPAINS",
      offChainContent: 4,
      scanned: 2,
      note: "Reads an address's transactions from the Etherscan API.",
    },
    {
      core: "0xcA7224Cc37116D72092e34259e6A5bfdB3009179",
      projectId: 6,
      name: "Filigree Collectors Edition Test 1",
      offChainContent: 1,
      note: "Loads files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0xcA7224Cc37116D72092e34259e6A5bfdB3009179",
      projectId: 8,
      name: "Filigree – Collector's Edition",
      offChainContent: 1,
      note: "Loads files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0xcA7224Cc37116D72092e34259e6A5bfdB3009179",
      projectId: 9,
      name: "Filigree – Digital Edition",
      offChainContent: 1,
      note: "Loads files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0xcA7224Cc37116D72092e34259e6A5bfdB3009179",
      projectId: 11,
      name: "Filigree Collectors Edition Final Test",
      offChainContent: 1,
      note: "Loads files from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0xcA7224Cc37116D72092e34259e6A5bfdB3009179",
      projectId: 23,
      name: "Moments - Collectors Edition",
      offChainContent: 0,
      scanned: 2,
      note: "Loads its image from its Flex asset; the artist's server is a last fallback, reached only when two IPFS gateways fail.",
    },
    {
      core: "0x6278C9ec3BAcf39DdaE3ada20e38a1A0C193976A",
      projectId: 3,
      name: "Intervals",
      offChainContent: 1,
      note: "Loads a file from Arweave that is not a Flex asset.",
    },
    {
      core: "0x9f22B52702E1C00B1318e1DACd543c17aD00774D",
      projectId: 2,
      name: "Scribble Together - first test",
      offChainContent: 2,
      note: "Loads content from the artist's server.",
    },
    {
      core: "0x28c470BF64a74f2b231f214b7F529353b80aefdD",
      projectId: 0,
      name: "Marfa Vertebrae",
      offChainContent: 2,
      note: "Loads images from jsDelivr (a GitHub repository).",
    },
    {
      core: "0xD574E7C79325ac6124EC58ef746ab285d72755a1",
      projectId: 101,
      name: "Fractal Symphony #test",
      offChainContent: 2,
      note: "Loads a web font from Google Fonts.",
    },
    {
      core: "0xD574E7C79325ac6124EC58ef746ab285d72755a1",
      projectId: 235,
      name: "Mementos",
      offChainContent: 2,
      note: "Loads an image from Amazon S3.",
    },
    {
      core: "0x51C9528be5B5427651683F7413095FB0354De6ca",
      projectId: 2026,
      name: "Milk",
      offChainContent: 1,
      note: "Loads files from IPFS by CIDs that are not Flex assets.",
    },
    {
      core: "0x12f976648178b0c37E7b7Ab218059b12b29dc78D",
      projectId: 19,
      name: "Overture",
      offChainContent: 2,
      note: "Loads a Unity WebGL build from the project's own web host.",
    },
    {
      core: "0x12f976648178b0c37E7b7Ab218059b12b29dc78D",
      projectId: 41,
      name: "minor revision to hosting",
      offChainContent: 2,
      note: "Loads a Unity WebGL build from the project's own web host.",
    },
    {
      core: "0x12f976648178b0c37E7b7Ab218059b12b29dc78D",
      projectId: 46,
      name: "coralCaladan++",
      offChainContent: 1,
      note: "Loads a file from IPFS by a CID that is not a Flex asset.",
    },
    {
      core: "0x12f976648178b0c37E7b7Ab218059b12b29dc78D",
      projectId: 225,
      name: "simplesrhooks",
      offChainContent: 4,
      note: "Reads Sepolia state from public RPC endpoints.",
    },
    {
      core: "0x12f976648178b0c37E7b7Ab218059b12b29dc78D",
      projectId: 270,
      name: "Poster Test",
      offChainContent: 4,
      note: "Reads Base state from public RPC endpoints.",
    },
    {
      core: "0x12f976648178b0c37E7b7Ab218059b12b29dc78D",
      projectId: 311,
      name: "GAMERS",
      offChainContent: 6,
      scanned: 2,
      note: "Loads ethers.js from jsDelivr; once played, it signs in, starts games and posts scores through the project's own server.",
    },
    {
      core: "0x3747a7C0959177B31dd91D20D00652de304011d9",
      projectId: 47,
      name: "AZ",
      offChainContent: 2,
      note: "Requests a Pinata gateway at a malformed path (/1pfs/), so not as IPFS content.",
    },
    {
      core: "0x3747a7C0959177B31dd91D20D00652de304011d9",
      projectId: 49,
      name: "Entr'acte Act 3 Testnet",
      offChainContent: 3,
      note: "Loads a file from Arweave that is not a Flex asset, and from the project's own servers.",
    },
  ],
};

export function projectKey(core: string, projectId: number): string {
  return `${core.toLowerCase()}-${projectId}`;
}
