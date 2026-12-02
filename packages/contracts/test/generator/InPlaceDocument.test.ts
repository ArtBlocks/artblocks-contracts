import { expect } from "chai";
import { ethers, network } from "hardhat";
import { Contract } from "ethers";
import { createHash } from "crypto";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";

/**
 * InPlaceDocument: the base64 encoder the generator uses for its data URI (ported from ABX FS's
 * FileDataReader, with two of its three per-byte masks applied after the shift rather than
 * before; see the library) and whole documents returned in place.
 *
 * The encoder suite follows FileDataReader's own (`FileDataReaderBase64.t.sol`). The encoder turns
 * 24 bytes into 32 characters per step by word arithmetic (a five-step bit spread, then a per-byte
 * map with no table), so the cases cover each part exhaustively: every six-bit value at every
 * position of a step (the map, from every byte of the word), every single set bit (the spread,
 * which only moves bits), and every length to 1,000 (the last step and the padding). Each case
 * runs in place, with the data `groups + 64` bytes into the encoding's space and everything else
 * junk, and is checked against Node's base64 and for writes outside the encoding.
 */

const CALL_GAS = 30_000_000;

/** Deterministic pseudo-random bytes. */
function deterministicBytes(length: number, label: string): Buffer {
  const out = Buffer.alloc(length);
  let block = createHash("sha256").update(label).digest();
  for (let i = 0; i < length; i += 32) {
    block.copy(out, i, 0, Math.min(32, length - i));
    block = createHash("sha256").update(block).digest();
  }
  return out;
}

/** The 24 bytes whose 32 six-bit values are all `background` but value `j`, which is `v` (j == 32: none). */
function step(v: number, j: number, background: number): Buffer {
  let bits = BigInt(0);
  for (let k = 0; k < 32; k++) {
    bits = (bits << BigInt(6)) | BigInt(k === j ? v : background);
  }
  return Buffer.from(bits.toString(16).padStart(48, "0"), "hex");
}

/** A 24-byte step with only bit `i` (0 = lowest) set, or with every bit but `i` set. */
function singleBit(i: number, invert = false): Buffer {
  let bits = BigInt(1) << BigInt(i);
  if (invert) bits = ((BigInt(1) << BigInt(192)) - BigInt(1)) ^ bits;
  return Buffer.from(bits.toString(16).padStart(48, "0"), "hex");
}

const hex = (b: Buffer) => `0x${b.toString("hex")}`;

async function rawCall(to: string, data: string): Promise<string> {
  return (await network.provider.request({
    method: "eth_call",
    params: [{ to, data, gas: ethers.utils.hexValue(CALL_GAS) }, "latest"],
  })) as string;
}

describe("InPlaceDocument", function () {
  async function deployHarness() {
    const harness = await (
      await ethers.getContractFactory("InPlaceDocumentHarnessMock")
    ).deploy();
    return { harness };
  }

  /**
   * Encodes `inputs` in place, in batches of at most `maxBatchBytes`, and checks every encoding
   * against Node's base64 and that the encoder wrote nothing outside it.
   */
  async function checkAll(
    harness: Contract,
    inputs: Buffer[],
    misalign = 0,
    maxBatchBytes = 24_000
  ) {
    let i = 0;
    while (i < inputs.length) {
      const batch: Buffer[] = [];
      let bytes = 0;
      while (
        i < inputs.length &&
        (batch.length === 0 || bytes + inputs[i].length <= maxBatchBytes)
      ) {
        bytes += inputs[i].length;
        batch.push(inputs[i++]);
      }
      const [encoded, clean] = await harness.encodeInPlaceBatch(
        batch.map(hex),
        misalign,
        { gasLimit: CALL_GAS }
      );
      batch.forEach((input, k) => {
        expect(clean[k], `memory outside the encoding changed (${hex(input)})`)
          .to.be.true;
        expect(
          Buffer.from(encoded[k].slice(2), "hex").toString("latin1"),
          `encoding of ${hex(input)}`
        ).to.equal(input.toString("base64"));
      });
    }
  }

  describe("encodeBase64", function () {
    it("encodes every six-bit value at every position of a step", async function () {
      const { harness } = await loadFixture(deployHarness);
      const inputs: Buffer[] = [];
      for (let v = 0; v < 64; v++) {
        inputs.push(step(0, 32, v));
        for (let j = 0; j < 32; j++) {
          inputs.push(step(v, j, 0));
          inputs.push(step(v, j, 63));
        }
      }
      expect(inputs.length).to.equal(64 * 65);
      await checkAll(harness, inputs);
    });

    it("encodes each of a step's 192 bits alone, as the only step and as the second of three", async function () {
      const { harness } = await loadFixture(deployHarness);
      const inputs: Buffer[] = [];
      for (let i = 0; i < 192; i++) {
        inputs.push(singleBit(i));
        inputs.push(
          Buffer.concat([Buffer.alloc(24), singleBit(i), Buffer.alloc(2)])
        );
        inputs.push(
          Buffer.concat([
            Buffer.alloc(24, 0xff),
            singleBit(i, true),
            Buffer.alloc(1, 0xff),
          ])
        );
      }
      await checkAll(harness, inputs);
    });

    it("encodes every length from 0 to 1,000", async function () {
      const { harness } = await loadFixture(deployHarness);
      const all = deterministicBytes(1000, "every length");
      const inputs: Buffer[] = [];
      for (let n = 0; n <= 1000; n++) inputs.push(all.subarray(0, n));
      const ones = Buffer.alloc(1000, 0xff);
      for (let n = 0; n <= 100; n++) inputs.push(ones.subarray(0, n));
      await checkAll(harness, inputs);
    });

    it("encodes at every alignment, including the generator's (22 bytes past a word)", async function () {
      const { harness } = await loadFixture(deployHarness);
      const all = deterministicBytes(200, "alignment");
      const inputs: Buffer[] = [];
      for (let n = 0; n <= 200; n++) inputs.push(all.subarray(0, n));
      for (const misalign of [1, 7, 22, 31]) {
        await checkAll(harness, inputs, misalign);
      }
    });

    it("matches Node's base64 on random inputs, short and long", async function () {
      const { harness } = await loadFixture(deployHarness);
      const inputs: Buffer[] = [];
      for (let k = 0; k < 300; k++) {
        const length =
          deterministicBytes(2, `length ${k}`).readUInt16BE(0) % 2000;
        inputs.push(deterministicBytes(length, `random ${k}`));
      }
      await checkAll(harness, inputs);
      for (const length of [24_001, 39_999, 40_000]) {
        await checkAll(
          harness,
          [deterministicBytes(length, `long ${length}`)],
          22,
          Infinity
        );
      }
    });

    // @dev About 16.5 gas per byte at this repository's optimizer setting (runs: 10). With ABX FS's
    // single 0x80-per-byte mask, used three times per step, it was about 20.5: solc loaded the
    // mask from code with CODECOPY at each use (see the library).
    it("costs under 18 gas per byte, under a quarter of OpenZeppelin's Base64 [ @skip-on-coverage ]", async function () {
      const { harness } = await loadFixture(deployHarness);
      const data = deterministicBytes(30_000, "gas");
      const [ours, openZeppelin] = await harness.gasOf(hex(data), {
        gasLimit: CALL_GAS,
      });
      console.log(
        `      encodeBase64, 30,000 bytes: ${ours} gas; OpenZeppelin Base64.encode: ${openZeppelin}`
      );
      expect(ours.toNumber()).to.be.lessThan(data.length * 18);
      expect(ours.mul(4).toNumber()).to.be.lessThan(openZeppelin.toNumber());
    });
  });

  describe("returnDocument and returnBase64DataUri", function () {
    const prefix = "data:text/html;base64,";
    const prefixBytes32 = ethers.utils.formatBytes32String(prefix);

    /** Splits `data` into parts of the given lengths, then the rest. */
    function parts(data: Buffer, lengths: number[]): Buffer[] {
      const out: Buffer[] = [];
      let offset = 0;
      for (const length of lengths) {
        out.push(data.subarray(offset, offset + length));
        offset += length;
      }
      out.push(data.subarray(offset));
      return out;
    }

    async function checkDocument(
      harness: Contract,
      documentParts: Buffer[],
      junk: number,
      shift: number
    ) {
      const content = Buffer.concat(documentParts);
      const iface = harness.interface;
      // the exact return data: abi.encode(content), padding zeroed
      const expectedDocument = ethers.utils.defaultAbiCoder.encode(
        ["bytes"],
        [content]
      );
      expect(
        await rawCall(
          harness.address,
          iface.encodeFunctionData("document", [
            documentParts.map(hex),
            junk,
            shift,
          ])
        ),
        `document of ${content.length} bytes`
      ).to.equal(expectedDocument);
      const expectedUri = ethers.utils.defaultAbiCoder.encode(
        ["string"],
        [prefix + content.toString("base64")]
      );
      expect(
        await rawCall(
          harness.address,
          iface.encodeFunctionData("dataUri", [
            documentParts.map(hex),
            junk,
            shift,
            prefixBytes32,
            prefix.length,
          ])
        ),
        `data URI of ${content.length} bytes`
      ).to.equal(expectedUri);
    }

    it("returns exactly abi.encode of the document and of its data URI, for every length to 300, over dirty memory", async function () {
      const { harness } = await loadFixture(deployHarness);
      const all = deterministicBytes(300, "documents");
      for (let n = 0; n <= 300; n++) {
        const content = all.subarray(0, n);
        // parts of uneven lengths, so appends land at every alignment
        await checkDocument(harness, parts(content, [1, 30, 2, 33]), 4096, 0);
      }
    });

    it("returns documents at unaligned starts and with empty parts", async function () {
      const { harness } = await loadFixture(deployHarness);
      const all = deterministicBytes(500, "unaligned");
      for (const shift of [0, 1, 22, 31, 32, 33]) {
        for (const n of [0, 1, 2, 3, 31, 32, 33, 64, 65, 499, 500]) {
          await checkDocument(
            harness,
            parts(all.subarray(0, n), [0, 5, 0, 0, 17]),
            8192,
            shift
          );
        }
      }
    });

    it("returns a large document and its data URI", async function () {
      const { harness } = await loadFixture(deployHarness);
      for (const n of [100_000, 100_001, 100_002]) {
        const content = deterministicBytes(n, `large ${n}`);
        await checkDocument(
          harness,
          parts(content, [24_576, 3, 40_000]),
          65_536,
          0
        );
      }
    });

    it("returns any prefix up to 32 bytes, and refuses a longer one", async function () {
      const { harness } = await loadFixture(deployHarness);
      const content = deterministicBytes(50, "prefixes");
      const word = Buffer.alloc(32, 0x61); // "aaaa…"
      for (const length of [0, 1, 21, 22, 31, 32]) {
        const result = await rawCall(
          harness.address,
          harness.interface.encodeFunctionData("dataUri", [
            [hex(content)],
            1024,
            0,
            hex(word), // bytes past `length` must be ignored
            length,
          ])
        );
        expect(result).to.equal(
          ethers.utils.defaultAbiCoder.encode(
            ["string"],
            ["a".repeat(length) + content.toString("base64")]
          )
        );
      }
      await expect(
        rawCall(
          harness.address,
          harness.interface.encodeFunctionData("dataUri", [
            [hex(content)],
            0,
            0,
            hex(word),
            33,
          ])
        )
      ).to.be.rejected;
    });
  });
});
