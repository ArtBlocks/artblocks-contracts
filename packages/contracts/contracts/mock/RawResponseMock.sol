// SPDX-License-Identifier: LGPL-3.0-only
// Created By: Art Blocks Inc.
pragma solidity 0.8.22;

/**
 * @title RawResponseMock
 * @notice TEST ONLY. Answers any call with bytes set in advance, returned or reverted with
 * exactly as set: for the whole call data, else for its selector. Calls with neither revert
 * with no data. Lets tests hand a contract malformed return data.
 * @dev Reads only its own storage, so its runtime code can be placed at any address with
 * `hardhat_setCode` and configured there.
 */
contract RawResponseMock {
    struct Response {
        bool set;
        bool reverts;
        bytes data;
    }

    mapping(bytes32 callDataHash => Response response) internal _byCallData;
    mapping(bytes4 selector => Response response) internal _bySelector;

    function setResponse(
        bytes calldata callData,
        bool reverts,
        bytes calldata data
    ) external {
        _byCallData[keccak256(callData)] = Response(true, reverts, data);
    }

    function setSelectorResponse(
        bytes4 selector,
        bool reverts,
        bytes calldata data
    ) external {
        _bySelector[selector] = Response(true, reverts, data);
    }

    fallback(bytes calldata callData) external returns (bytes memory) {
        Response memory response = _byCallData[keccak256(callData)];
        if (!response.set) {
            response = _bySelector[msg.sig];
        }
        if (!response.set) {
            revert();
        }
        bytes memory data = response.data;
        if (response.reverts) {
            assembly {
                revert(add(data, 0x20), mload(data))
            }
        }
        // @dev returned raw: not ABI-encoded again
        assembly {
            return(add(data, 0x20), mload(data))
        }
    }
}
