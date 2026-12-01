// SPDX-License-Identifier: MIT
// Created By: Art Blocks Inc.
// `encodeBase64` is ported from ABX FS's FileDataReader `_encodeBase64`
// (https://github.com/ArtBlocks/abxfs, packages/contracts-companion/src/FileDataReader.sol, MIT),
// with one change, described at the function.
pragma solidity ^0.8.22;

/**
 * @title InPlaceDocument
 * @author Art Blocks Inc.
 * @notice Writes a document (a `bytes` value) in one buffer at the end of memory, then returns it
 * from the current call where it is: as it is, or as a base64 data URI encoded in place.
 * @dev A view that assembles a large document pays for the memory it touches, at a cost
 * quadratic in the highest address touched. Assembled the usual way, the document is copied
 * several times: into each intermediate value, into the ABI encoding of any external call that
 * assembles it and out of that call's return data, and into the ABI encoding of the return
 * value. Here each part is written once, at its place in the document, and the document is
 * returned with no copy.
 *
 * Layout, from `doc`, the address of the document's length word:
 *
 *     doc - 0x20   ABI head (0x20), written when the document is returned
 *     doc          the document's length, written when it is returned
 *     doc + 0x20   the content, from `doc + 0x20` to `end`
 *
 * While a document is open, the free memory pointer is `end` rounded up to a whole word: the
 * document is the last allocation, and grows in place. Nothing else may be allocated in memory
 * until it is returned, since the next part is written where that allocation would be. Parts are
 * written in whole words, so up to 31 bytes past `end` may hold junk; the next part writes over
 * it, and the document's padding is zeroed when it is returned.
 */
library InPlaceDocument {
    /**
     * @notice Opens a document at the free memory pointer.
     * @return doc The address of the document's length word.
     * @return end The end of the (empty) content, where the first part goes.
     */
    function open() internal pure returns (uint256 doc, uint256 end) {
        assembly ("memory-safe") {
            // one word for the ABI head, then the length word
            doc := add(mload(0x40), 0x20)
            end := add(doc, 0x20)
            mstore(0x40, end)
        }
    }

    /**
     * @notice Appends `data` to the document ending at `end`.
     * @return The document's new end.
     */
    function appendBytes(
        uint256 end,
        bytes memory data
    ) internal pure returns (uint256) {
        assembly ("memory-safe") {
            let length := mload(data)
            let src := add(data, 0x20)
            for {
                let i := 0
            } lt(i, length) {
                i := add(i, 0x20)
            } {
                mstore(add(end, i), mload(add(src, i)))
            }
            end := add(end, length)
            mstore(0x40, and(add(end, 0x1f), not(0x1f)))
        }
        return end;
    }

    /**
     * @notice Claims the memory up to `end`, after content was written there directly (e.g.
     * copied from return data).
     */
    function claim(uint256 end) internal pure {
        assembly ("memory-safe") {
            mstore(0x40, and(add(end, 0x1f), not(0x1f)))
        }
    }

    /**
     * @notice Returns from the current call with the document `doc` (content up to `end`) as the
     * ABI-encoded `string`/`bytes` return value, in place: exactly `abi.encode(content)`, padding
     * zeroed.
     * @dev Never returns to its caller. The return type only lets a caller end with
     * `return returnDocument(doc, end);`.
     */
    function returnDocument(
        uint256 doc,
        uint256 end
    ) internal pure returns (string memory document) {
        assembly ("memory-safe") {
            document := doc
            let length := sub(end, add(doc, 0x20))
            mstore(doc, length)
            // the padding to a whole word, which a part may have left junk in
            mstore(end, 0)
            mstore(sub(doc, 0x20), 0x20)
            return(sub(doc, 0x20), add(0x40, and(add(length, 0x1f), not(0x1f))))
        }
    }

    /**
     * @notice Returns from the current call with `prefix` followed by the base64 (RFC 4648,
     * padded) of the document `doc` (content up to `end`), as the ABI-encoded `string` return
     * value, in place: exactly `abi.encode(string.concat(prefix, Base64.encode(content)))`.
     * @param prefix The prefix, left-aligned; bytes past `prefixLength` are ignored.
     * @param prefixLength The prefix's length, at most 32.
     * @dev Never returns to its caller (see `returnDocument`). The document becomes the encoding's
     * input where `encodeBase64` reads in place: `groups + 64` bytes into the space the encoding
     * fills, after the prefix, with the word after it zero. Moving it there is one copy through the
     * identity precompile, which copies overlapping memory exactly (MCOPY needs Cancun; this
     * library targets the repository's EVM version).
     */
    function returnBase64DataUri(
        uint256 doc,
        uint256 end,
        bytes32 prefix,
        uint256 prefixLength
    ) internal view returns (string memory dataUri) {
        uint256 size;
        uint256 src;
        uint256 dst;
        assembly ("memory-safe") {
            if gt(prefixLength, 0x20) {
                revert(0, 0)
            }
            let content := add(doc, 0x20)
            size := sub(end, content)
            dst := add(content, prefixLength)
            src := add(add(dst, div(add(size, 2), 3)), 0x40)
            if iszero(staticcall(gas(), 0x04, content, size, src, size)) {
                revert(0, 0)
            }
            mstore(add(src, size), 0)
            // The prefix, then zeros to the end of its word. The encoding (if any) writes over
            // the zeros; with no encoding they are the return value's padding.
            mstore(content, and(prefix, not(shr(shl(3, prefixLength), not(0)))))
        }
        encodeBase64(src, size, dst);
        assembly ("memory-safe") {
            dataUri := doc
            let length := add(prefixLength, shl(2, div(add(size, 2), 3)))
            mstore(doc, length)
            mstore(sub(doc, 0x20), 0x20)
            return(sub(doc, 0x20), add(0x40, and(add(length, 0x1f), not(0x1f))))
        }
    }

    /// @dev Base64-encodes (RFC 4648, padded) the `size` bytes at `src` to `dst`, front to back, and zeroes the word
    ///      after the encoding. Each step turns 24 bytes into 32 characters in one word, by arithmetic, with no table:
    ///
    ///      1. Spread. The 24 bytes are 32 six-bit values `v`, the first in the high bits. Five steps move value `j` to
    ///         the low six bits of byte `j`: the high 16 values up 32 bits, then in each 128-bit lane the high 8 up 16,
    ///         then 4 up 8, 2 up 4 and 1 up 2. A step moves the bits under a mask `m` up `d` places by adding
    ///         `(x & m) * (2^d - 1)`, which is `x - (x & m) + ((x & m) << d)`; the bits it moves land on zeros and stay
    ///         below bit 256.
    ///      2. Map. Byte `j` becomes `v + 65 + 6[v >= 26] - 75[v >= 52] - 15[v >= 62] + 3[v >= 63]`: `A`-`Z`, `a`-`z`,
    ///         `0`-`9`, `+`, `/`. `[v >= t]` is bit 7 of `v + 128 - t`, which is at most 165, so those additions carry
    ///         nothing between bytes; for `v >= 62`, `[v >= 63]` is bit 0 of `v`. The sum's bytes are each a character
    ///         (43 to 122), so the word holds exactly those bytes, whatever the order of its terms.
    ///
    ///      The one change from ABX FS: bit 7 of each byte of `v + 128 - t` is moved to bit 0 of that byte by masking
    ///      with `0x80...80`, then shifting right 7, for `[v >= 26]` only. For `[v >= 52]` it is shifting right 7, then
    ///      masking with `0x01...01`; for `[v >= 62]`, shifting right 6, masking with `0x02...02`, then shifting right
    ///      1. Each picks the same bit, so the result is the same. With one 32-byte mask used three times per step,
    ///      solc at this repository's optimizer setting (runs: 10) loads it from code with CODECOPY at each use; with
    ///      three masks used once each, it pushes them. That makes the encoder about 16.5 gas per byte here rather
    ///      than 20.5.
    ///
    ///      In place: `src` lies `groups + 64` bytes past `dst`, where `groups = ceil(size / 3)`. Step `k` loads the
    ///      word at `src + 24k`, keeps its first 24 bytes, and writes the 32 bytes at `dst + 32k`. The writes before it
    ///      end at `dst + 32k`, which is at most `src + 24k` because `8k < size / 3 <= groups` for every step
    ///      `k < ceil(size / 24)`. So no write reaches a byte before it is read, and the word after the data is still
    ///      zero (the caller zeroes it) when the last step reads it as the bits past the data's end. The last step's
    ///      zeros encode as at most 31 characters past the encoding's end; the padding, then the zeroed word after the
    ///      encoding, overwrite them.
    function encodeBase64(
        uint256 src,
        uint256 size,
        uint256 dst
    ) internal pure {
        assembly ("memory-safe") {
            if size {
                let end := add(dst, shl(2, div(add(size, 2), 3)))
                let ptr := dst
                let data := src
                for {

                } 1 {

                } {
                    let x := shr(64, mload(data))
                    // Spread.
                    x := add(
                        x,
                        mul(
                            and(
                                x,
                                0x0000000000000000ffffffffffffffffffffffff000000000000000000000000
                            ),
                            0xffffffff
                        )
                    )
                    x := add(
                        x,
                        mul(
                            and(
                                x,
                                0x00000000ffffffffffff00000000000000000000ffffffffffff000000000000
                            ),
                            0xffff
                        )
                    )
                    x := add(
                        x,
                        mul(
                            and(
                                x,
                                0x0000ffffff0000000000ffffff0000000000ffffff0000000000ffffff000000
                            ),
                            0xff
                        )
                    )
                    x := add(
                        x,
                        mul(
                            and(
                                x,
                                0x00fff00000fff00000fff00000fff00000fff00000fff00000fff00000fff000
                            ),
                            0xf
                        )
                    )
                    x := add(
                        x,
                        mul(
                            and(
                                x,
                                0x0fc00fc00fc00fc00fc00fc00fc00fc00fc00fc00fc00fc00fc00fc00fc00fc0
                            ),
                            0x3
                        )
                    )
                    // Map. `[v >= 26]`, `[v >= 52]` and `[v >= 62]` in bit 0 of each byte; `[v >= 63]` is `ge62 & v`.
                    let ge26 := shr(
                        7,
                        and(
                            add(
                                x,
                                0x6666666666666666666666666666666666666666666666666666666666666666
                            ),
                            0x8080808080808080808080808080808080808080808080808080808080808080
                        )
                    )
                    let ge52 := and(
                        shr(
                            7,
                            add(
                                x,
                                0x4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c
                            )
                        ),
                        0x0101010101010101010101010101010101010101010101010101010101010101
                    )
                    let ge62 := shr(
                        1,
                        and(
                            shr(
                                6,
                                add(
                                    x,
                                    0x4242424242424242424242424242424242424242424242424242424242424242
                                )
                            ),
                            0x0202020202020202020202020202020202020202020202020202020202020202
                        )
                    )
                    mstore(
                        ptr,
                        sub(
                            add(
                                x,
                                add(
                                    0x4141414141414141414141414141414141414141414141414141414141414141,
                                    add(mul(ge26, 6), mul(and(ge62, x), 3))
                                )
                            ),
                            add(mul(ge52, 75), mul(ge62, 15))
                        )
                    )
                    ptr := add(ptr, 0x20)
                    if iszero(lt(ptr, end)) {
                        break
                    }
                    data := add(data, 24)
                }
                // `o = [0, 2, 1][size % 3]` padding characters at the encoding's end; then the word after it is zeroed,
                // which clears the last step's extra characters and pads the encoding to a whole word.
                let o := div(2, mod(size, 3))
                mstore(sub(end, o), shl(240, 0x3d3d))
                mstore(end, 0)
            }
        }
    }
}
