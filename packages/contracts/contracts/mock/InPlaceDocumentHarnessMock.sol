// SPDX-License-Identifier: LGPL-3.0-only
// Created By: Art Blocks Inc.
pragma solidity 0.8.22;

import {InPlaceDocument} from "../generator/InPlaceDocument.sol";
import {Base64} from "@openzeppelin-5.0/contracts/utils/Base64.sol";

/**
 * @title InPlaceDocumentHarnessMock
 * @notice TEST ONLY. Exposes InPlaceDocument: its base64 encoder in the buffer layout it encodes
 * in place (the layout of ABX FS FileDataReader's own harness), and whole documents returned as
 * they are or as data URIs, over memory deliberately left dirty.
 */
contract InPlaceDocumentHarnessMock {
    /**
     * @notice Runs `encodeBase64` with the data `groups + 64` bytes into the space its encoding
     * fills, and the word after the data zero. Everything else from the encoding's start to four
     * words past the allocation starts as junk (all ones), so a read of any byte but the data and
     * its zero word, or a write outside the encoding's words, shows.
     * @param misalign Bytes past a word boundary the encoding starts at (the generator's starts 22
     * bytes past one, after the data URI prefix).
     * @return encoded The encoding, where it was written.
     * @return clean Whether the encoder left everything else alone: scratch space, the free memory
     * pointer, the zero slot, the length word before the encoding, and the four words past the
     * allocation; and whether it zeroed the word after a nonempty encoding.
     */
    function encodeInPlace(
        bytes memory data,
        uint256 misalign
    ) public pure returns (bytes memory encoded, bool clean) {
        uint256 size = data.length;
        uint256 groups = (size + 2) / 3;
        uint256 outLength = groups << 2;
        uint256 out;
        uint256 at;
        uint256 end;
        assembly ("memory-safe") {
            let lengthWord := add(mload(0x40), and(misalign, 0x1f))
            out := add(lengthWord, 0x20)
            at := add(out, add(groups, 0x40))
            end := add(add(out, and(add(outLength, 0x1f), not(0x1f))), 0x20)
            let dataEnd := add(add(at, size), 0x20)
            if gt(dataEnd, end) {
                end := dataEnd
            }
            end := and(add(end, 0x1f), not(0x1f))
            mstore(0x40, end)
            for {
                let p := out
            } lt(p, add(end, 0x80)) {
                p := add(p, 0x20)
            } {
                mstore(p, not(0))
            }
            mstore(lengthWord, outLength)
            for {
                let i := 0
            } lt(i, size) {
                i := add(i, 0x20)
            } {
                mstore(add(at, i), mload(add(add(data, 0x20), i)))
            }
            mstore(add(at, size), 0)
            mstore(0x00, 0x5c5c5c5c)
            mstore(0x20, 0xa5a5a5a5)
        }
        InPlaceDocument.encodeBase64(at, size, out);
        assembly ("memory-safe") {
            clean := and(
                eq(mload(0x00), 0x5c5c5c5c),
                eq(mload(0x20), 0xa5a5a5a5)
            )
            clean := and(clean, and(eq(mload(0x40), end), iszero(mload(0x60))))
            clean := and(clean, eq(mload(sub(out, 0x20)), outLength))
            if size {
                clean := and(clean, iszero(mload(add(out, outLength))))
            }
            for {
                let p := end
            } lt(p, add(end, 0x80)) {
                p := add(p, 0x20)
            } {
                clean := and(clean, eq(mload(p), not(0)))
            }
            encoded := sub(out, 0x20)
        }
        // restore a word-aligned free memory pointer past the encoding for the caller
        assembly ("memory-safe") {
            mstore(0x40, add(end, 0x80))
        }
    }

    /// @notice `encodeInPlace` over many inputs in one call.
    function encodeInPlaceBatch(
        bytes[] memory data,
        uint256 misalign
    ) external pure returns (bytes[] memory encoded, bool[] memory clean) {
        encoded = new bytes[](data.length);
        clean = new bool[](data.length);
        for (uint256 i = 0; i < data.length; i++) {
            (encoded[i], clean[i]) = encodeInPlace(data[i], misalign);
        }
    }

    /// @dev Fills `junk` bytes past the free memory pointer with ones, so nothing can rely on
    /// fresh (zero) memory, then shifts the free memory pointer by `shift` bytes.
    function _dirty(uint256 junk, uint256 shift) private pure {
        assembly ("memory-safe") {
            let p := mload(0x40)
            for {
                let i := 0
            } lt(i, junk) {
                i := add(i, 0x20)
            } {
                mstore(add(p, i), not(0))
            }
            mstore(0x40, add(p, shift))
        }
    }

    /// @dev Opens a document and appends `parts`, over dirty memory.
    function _write(
        bytes[] memory parts,
        uint256 junk,
        uint256 shift
    ) private pure returns (uint256 doc, uint256 end) {
        _dirty(junk, shift);
        (doc, end) = InPlaceDocument.open();
        for (uint256 i = 0; i < parts.length; i++) {
            end = InPlaceDocument.appendBytes(end, parts[i]);
        }
    }

    /// @notice The concatenation of `parts`, returned in place.
    function document(
        bytes[] memory parts,
        uint256 junk,
        uint256 shift
    ) external pure returns (string memory) {
        (uint256 doc, uint256 end) = _write(parts, junk, shift);
        return InPlaceDocument.returnDocument(doc, end);
    }

    /// @notice `prefix` then the base64 of the concatenation of `parts`, returned in place.
    function dataUri(
        bytes[] memory parts,
        uint256 junk,
        uint256 shift,
        bytes32 prefix,
        uint256 prefixLength
    ) external view returns (string memory) {
        (uint256 doc, uint256 end) = _write(parts, junk, shift);
        return
            InPlaceDocument.returnBase64DataUri(doc, end, prefix, prefixLength);
    }

    /**
     * @notice Gas of `encodeBase64` alone, in its in-place layout, and of OpenZeppelin's
     * `Base64.encode` on the same bytes.
     */
    function gasOf(
        bytes memory data
    ) external view returns (uint256 ours, uint256 openZeppelin) {
        uint256 size = data.length;
        uint256 out;
        uint256 at;
        assembly ("memory-safe") {
            out := add(mload(0x40), 0x20)
            at := add(out, add(div(add(size, 2), 3), 0x40))
            for {
                let i := 0
            } lt(i, size) {
                i := add(i, 0x20)
            } {
                mstore(add(at, i), mload(add(add(data, 0x20), i)))
            }
            mstore(add(at, size), 0)
            // touch the encoding's last word, so the count pays no memory expansion
            mstore(add(out, shl(2, div(add(size, 2), 3))), 0)
            mstore(0x40, add(add(at, size), 0x40))
        }
        uint256 g = gasleft();
        InPlaceDocument.encodeBase64(at, size, out);
        ours = g - gasleft();
        g = gasleft();
        Base64.encode(data);
        openZeppelin = g - gasleft();
    }
}
