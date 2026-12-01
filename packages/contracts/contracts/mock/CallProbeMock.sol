// SPDX-License-Identifier: LGPL-3.0-only
// Created By: Art Blocks Inc.
pragma solidity 0.8.22;

/**
 * @title CallProbeMock
 * @notice TEST ONLY. Makes a static call and returns exactly what it returned or reverted with,
 * and the gas it consumed, measured as GasProbeMock measures it. Lets tests and scripts compare
 * two contracts' raw return data and revert data byte for byte.
 */
contract CallProbeMock {
    function probe(
        address target,
        bytes calldata data
    ) external view returns (uint256 gasUsed, bool ok, bytes memory result) {
        uint256 gasBefore = gasleft();
        (ok, result) = target.staticcall(data);
        gasUsed = gasBefore - gasleft();
    }
}
