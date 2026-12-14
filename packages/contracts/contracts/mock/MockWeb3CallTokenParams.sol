// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.22;

// Created By: Art Blocks Inc.

import {Web3Call} from "../web3call/Web3Call.sol";

/**
 * @title Mock web3call contract that returns whatever token params it is given
 * @author Art Blocks Inc.
 * @notice For tests only: `getTokenParams` returns the params last set with `setTokenParams`, for
 * every core contract and token. Declares IWeb3Call through ERC165, as the universal bytecode storage
 * reader requires to report it as a web3call contract.
 */
contract MockWeb3CallTokenParams is Web3Call {
    TokenParam[] private _tokenParams;

    function setTokenParams(TokenParam[] calldata tokenParams) external {
        delete _tokenParams;
        for (uint256 i = 0; i < tokenParams.length; i++) {
            _tokenParams.push(tokenParams[i]);
        }
    }

    function getTokenParams(
        address /*coreContract*/,
        uint256 /*tokenId*/
    ) external view returns (TokenParam[] memory) {
        return _tokenParams;
    }
}
