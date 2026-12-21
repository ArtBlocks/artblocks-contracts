// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.22;

import "../interfaces/v0.8.x/IDependencyRegistryV0.sol";
import "../interfaces/v0.8.x/IGenArt721CoreProjectScriptV0.sol";
import "../interfaces/v0.8.x/IGenArt721CoreProjectScriptV1.sol";
import "../interfaces/v0.8.x/IGenArt721CoreTokenHashProviderV0.sol";
import "../interfaces/v0.8.x/IGenArt721CoreTokenHashProviderV1.sol";
import "../interfaces/v0.8.x/IGenArt721GeneratorV0.sol";
import {IGenArt721CoreContractV3_Engine_Flex} from "../interfaces/v0.8.x/IGenArt721CoreContractV3_Engine_Flex.sol";
import {IUniversalBytecodeStorageReader} from "../interfaces/v0.8.x/IUniversalBytecodeStorageReader.sol";
import {IBytecodeStorageReader_Base} from "../interfaces/v0.8.x/IBytecodeStorageReader_Base.sol";
import {IAbxfsFileDataReader} from "../interfaces/v0.8.x/IAbxfsFileDataReader.sol";
import {AbxfsCanonical} from "../libs/v0.8.x/AbxfsCanonical.sol";
import {IWeb3Call} from "../interfaces/v0.8.x/IWeb3Call.sol";

import "../libs/v0.8.x/Bytes32Strings.sol";
import {ABHelpers} from "../libs/v0.8.x/ABHelpers.sol";
import {InPlaceDocument} from "./InPlaceDocument.sol";
import {IPFS_GATEWAY_FALLBACK_SCRIPT} from "./IpfsGatewayFallbackScript.sol";

import "@openzeppelin-4.7/contracts/utils/Strings.sol";
import "@openzeppelin-4.8/contracts-upgradeable/proxy/utils/Initializable.sol";

import {IScriptyBuilderV2} from "scripty.sol/contracts/scripty/interfaces/IScriptyBuilderV2.sol";

// @dev legacy interface for V2 flex contracts - used to get external legacy asset dependencies
interface ILegacyGenArt721CoreV2_PBAB_Flex {
    enum LegacyExternalAssetDependencyType {
        IPFS,
        ARWEAVE
    }
    // legacy struct for V2 flex contracts
    struct LegacyExternalAssetDependencyWithoutData {
        string cid;
        LegacyExternalAssetDependencyType dependencyType;
    }

    function projectExternalAssetDependencyByIndex(
        uint256 _projectId,
        uint256 _index
    ) external view returns (LegacyExternalAssetDependencyWithoutData memory);
}

/**
 * @title GenArt721GeneratorV0
 * @author Art Blocks Inc.
 * @notice This contract is used to generate the HTML for Art Blocks tokens
 * by combining the dependency script, project script, token data.
 * @dev A token's document is `<html><head>[head tags]</head><body>[body tags]</body></html>`,
 * the format ScriptyBuilderV2 builds, and this contract assembled it through ScriptyBuilderV2
 * until it began assembling it itself. It gathers the document's parts first, then writes them in
 * order into one buffer at the end of memory, copying the large ones (ABX FS dependency files, the
 * gunzip script, the project script) straight from return data, and returns the buffer in place,
 * base64-encoding it in place for the data URI (see InPlaceDocument). A view's memory costs
 * quadratically in its size, and each copy of an inlined dependency multiplied it. `scriptyBuilder`
 * is no longer read; it is kept, with its setter and event, for storage layout and ABI.
 */
contract GenArt721GeneratorV0 is Initializable, IGenArt721GeneratorV0 {
    using Bytes32Strings for bytes32;
    using Bytes32Strings for string;

    // @dev This is an upgradable contract so we need to maintain
    // the order of the variables to ensure we don't overwrite
    // storage when upgrading.
    IDependencyRegistryV0 public dependencyRegistry;
    IScriptyBuilderV2 public scriptyBuilder;
    address public gunzipScriptBytecodeAddress;
    IUniversalBytecodeStorageReader public universalBytecodeStorageReader;

    // @dev contants do not use sequential storage slots, and may be added/removed from upgradeable contracts
    bytes32 constant JS_AT_NA_BYTES32 =
        0x6a73406e61000000000000000000000000000000000000000000000000000000; // "js@na"
    bytes32 constant SVG_AT_NA_BYTES32 =
        0x737667406e610000000000000000000000000000000000000000000000000000; // "svg@na"
    bytes32 constant CUSTOM_AT_NA_BYTES32 =
        0x637573746f6d406e610000000000000000000000000000000000000000000000; // "custom@na"
    bytes32 constant JS_LEGACY_AT_NA_BYTES32 =
        0x6a732d6c6567616379406e610000000000000000000000000000000000000000; // "js-legacy@na"
    // @dev The ABX FS FileDataReader, through which dependency scripts are read from ABX FS (the
    // same address on every chain ABX FS supports; see AbxfsCanonical).
    IAbxfsFileDataReader public constant ABXFS_FILE_DATA_READER =
        IAbxfsFileDataReader(AbxfsCanonical.FILE_DATA_READER);

    // @dev The fixed text of a token's document.
    bytes constant HTML_HEAD_OPEN = "<html><head>";
    bytes constant STYLE_TAG =
        "<style>html{height:100%}body{min-height:100%;margin:0;padding:0}canvas{padding:0;margin:auto;display:block;position:absolute;top:0;bottom:0;left:0;right:0}</style>";
    bytes constant TOKEN_DATA_SCRIPT_OPEN =
        "<script>let tokenData = JSON.parse(`";
    // @dev decode any base64 encoded flex data in the browser while parsing the json
    bytes constant TOKEN_DATA_SCRIPT_CLOSE =
        '`, (key, value) => key === "data" && value !== null ? value.startsWith("#web3call#") ? Object.entries(JSON.parse(atob(value.slice(10)))).reduce((acc, [k, v]) => ((acc[atob(k)] = atob(v)), acc), {}) : atob(value) : value);</script>';
    bytes constant HTML_HEAD_CLOSE_BODY_OPEN = "</head><body>";
    bytes constant HTML_BODY_CLOSE = "</body></html>";
    bytes constant SCRIPT_TAG_CLOSE = "</script>";
    // @dev <script type="text/javascript+gzip" src="data:text/javascript;base64,[script]"></script>
    bytes constant GZIP_DATA_URI_SCRIPT_TAG_OPEN =
        '<script type="text/javascript+gzip" src="data:text/javascript;base64,';
    // @dev <script src="data:text/javascript;base64,[script]"></script>
    bytes constant DATA_URI_SCRIPT_TAG_OPEN =
        '<script src="data:text/javascript;base64,';
    bytes constant DATA_URI_SCRIPT_TAG_CLOSE = '"></script>';
    // @dev An ES module dependency's ABX FS file, its gzip bytes base64 encoded, kept inert: the
    // browser does not run a script element of this type. MODULE_LOADER_SCRIPT reads it.
    bytes constant MODULE_DATA_SCRIPT_TAG_OPEN =
        '<script type="application/gzip" data-module="';
    bytes constant MODULE_DATA_SCRIPT_TAG_OPEN_END = '">';
    // @dev Runs after the gunzip script, which defines `gunzipSync`, and before the project script.
    // It inflates each inert module and maps the module's name to it, as a data URI, with an import
    // map, so the project's `import ... from "<name>"` resolves to the bytes read from ABX FS. The
    // map is added before the parser reaches any module script, which is what import maps require.
    // A data URI keeps the page within the script sources it already uses (the gunzip script and
    // inlined dependencies are data URIs too).
    bytes constant MODULE_LOADER_SCRIPT =
        '<script>(()=>{const m={};for(const e of document.querySelectorAll("script[data-module]")){const b=gunzipSync(Uint8Array.from(atob(e.textContent),c=>c.charCodeAt(0)));let s="";for(let i=0;i<b.length;i+=32768)s+=String.fromCharCode.apply(null,b.subarray(i,i+32768));m[e.dataset.module]="data:text/javascript;base64,"+btoa(s)}const t=document.createElement("script");t.type="importmap";t.textContent=JSON.stringify({imports:m});document.head.appendChild(t)})()</script>';
    bytes32 constant HTML_BASE64_DATA_URI_PREFIX = "data:text/html;base64,";
    uint256 constant HTML_BASE64_DATA_URI_PREFIX_LENGTH = 22;

    // @dev Kinds of DocumentPart.
    uint256 constant PART_LITERAL = 0;
    uint256 constant PART_ABXFS_FILE = 1;
    uint256 constant PART_GUNZIP_SCRIPT = 2;
    uint256 constant PART_PROJECT_SCRIPT = 3;
    uint256 constant PART_BASE64 = 4;

    /**
     * @dev A part of a token's document: `literal`, or content read into the document as it is
     * written: the ABX FS file `abxfsFileCid`, base64 encoded (PART_ABXFS_FILE), the gunzip
     * script (PART_GUNZIP_SCRIPT), the project script (PART_PROJECT_SCRIPT), or `literal` base64
     * encoded (PART_BASE64).
     */
    struct DocumentPart {
        uint256 kind;
        bytes32 abxfsFileCid;
        bytes literal;
    }

    /**
     * @dev Where a project's script is read from, found before any of it is read: the bytecode
     * addresses of its chunks (V3 and later cores), or the number of its chunks (older cores, read
     * with projectScriptByIndex). Neither, for an empty script.
     */
    struct ProjectScriptSource {
        address coreContract;
        uint256 projectId;
        address[] bytecodeChunks;
        uint256 legacyChunkCount;
    }

    /**
     * @dev A token's token data, a JSON object, in pieces: `literals[0]`, the base64 of
     * `payloads[0]`, `literals[1]`, ... the base64 of `payloads[payloadCount - 1]`,
     * `literals[payloadCount]`. The payloads are its large values (flex ONCHAIN data and web3call
     * parameters), which are base64 encoded straight into the document rather than into a copy of
     * the token data first. `hasPreferredIPFSGateway` is true when the token's core contract
     * is a flex contract that sets a preferred IPFS gateway.
     */
    struct TokenData {
        bytes[] literals;
        bytes[] payloads;
        uint256 payloadCount;
        bytes32[] dependencyRegistryAssetNameAndVersions;
        bool hasPreferredIPFSGateway;
    }

    /// @dev A token's document: `parts[0 .. partCount)` in order.
    struct TokenDocument {
        DocumentPart[] parts;
        uint256 partCount;
        ProjectScriptSource projectScript;
    }

    function _onlySupportedCoreContract(address coreContract) internal view {
        require(
            dependencyRegistry.isSupportedCoreContract(coreContract),
            "Unsupported core contract"
        );
    }

    function _onlyDependencyRegistryAdminACL(bytes4 selector) internal {
        require(
            dependencyRegistry.adminACLAllowed({
                sender: msg.sender,
                contract_: address(this),
                selector: selector
            }),
            "Only DependencyRegistry AdminACL"
        );
    }

    /**
     * @notice Initializer for the GenArt721GeneratorV0 contract.
     * @param _dependencyRegistry The address of the DependencyRegistry
     * contract to be used for retrieving dependency scripts.
     * @param _scriptyBuilder The address of a ScriptyBuilderV2 contract. Recorded only: token
     * HTML is assembled by this contract.
     * @param _gunzipScriptBytecodeAddress The address of the gunzip script bytecode
     * storage contract used to gunzip the dependency scripts in the browser.
     * @param _universalBytecodeStorageReader The address of the universal bytecode storage reader contract.
     */
    function initialize(
        address _dependencyRegistry,
        address _scriptyBuilder,
        address _gunzipScriptBytecodeAddress,
        address _universalBytecodeStorageReader
    ) public initializer {
        dependencyRegistry = IDependencyRegistryV0(_dependencyRegistry);
        scriptyBuilder = IScriptyBuilderV2(_scriptyBuilder);
        gunzipScriptBytecodeAddress = _gunzipScriptBytecodeAddress;
        universalBytecodeStorageReader = IUniversalBytecodeStorageReader(
            _universalBytecodeStorageReader
        );

        emit DependencyRegistryUpdated(_dependencyRegistry);
        emit ScriptyBuilderUpdated(_scriptyBuilder);
        emit GunzipScriptBytecodeAddressUpdated(_gunzipScriptBytecodeAddress);
        emit UniversalBytecodeStorageReaderUpdated(
            _universalBytecodeStorageReader
        );
    }

    /**
     * @notice Set the DependencyRegistry contract address.
     * @param _dependencyRegistry The address of the DependencyRegistry
     * contract to be used for retrieving dependency scripts.
     * @dev This function is gated to only the DependencyRegistry AdminACL.
     * If an address is passed that does not implement the adminACLAllowed
     * function, we will lose access to the write functions on this contract.
     */
    function updateDependencyRegistry(address _dependencyRegistry) external {
        _onlyDependencyRegistryAdminACL(this.updateDependencyRegistry.selector);

        dependencyRegistry = IDependencyRegistryV0(_dependencyRegistry);
        emit DependencyRegistryUpdated(_dependencyRegistry);
    }

    /**
     * @notice Set the ScriptyBuilder contract address.
     * @param _scriptyBuilder The address of a ScriptyBuilderV2 contract.
     * @dev This function is gated to only the DependencyRegistry AdminACL. The address is
     * recorded only: token HTML is assembled by this contract, which no longer calls it. Kept for
     * the storage layout and ABI.
     */
    function updateScriptyBuilder(address _scriptyBuilder) external {
        _onlyDependencyRegistryAdminACL(this.updateScriptyBuilder.selector);

        scriptyBuilder = IScriptyBuilderV2(_scriptyBuilder);
        emit ScriptyBuilderUpdated(_scriptyBuilder);
    }

    /**
     * @notice Set the gunzip script address.
     * @param _gunzipScriptBytecodeAddress The address of the gunzip script bytecode
     * storage contract used to gunzip the dependency scripts in the browser.
     * @dev This function is gated to only the DependencyRegistry AdminACL.
     */
    function updateGunzipScriptBytecodeAddress(
        address _gunzipScriptBytecodeAddress
    ) external {
        _onlyDependencyRegistryAdminACL(
            this.updateGunzipScriptBytecodeAddress.selector
        );

        gunzipScriptBytecodeAddress = _gunzipScriptBytecodeAddress;
        emit GunzipScriptBytecodeAddressUpdated(_gunzipScriptBytecodeAddress);
    }

    /**
     * @notice Set the universalBytecodeStorageReader contract address.
     * @param _universalBytecodeStorageReader The address of the universal bytecode storage reader contract.
     * @dev This function is gated to only the DependencyRegistry AdminACL.
     */
    function updateUniversalBytecodeStorageReader(
        address _universalBytecodeStorageReader
    ) external {
        _onlyDependencyRegistryAdminACL(
            this.updateUniversalBytecodeStorageReader.selector
        );

        universalBytecodeStorageReader = IUniversalBytecodeStorageReader(
            _universalBytecodeStorageReader
        );
        emit UniversalBytecodeStorageReaderUpdated(
            _universalBytecodeStorageReader
        );
    }

    /**
     * @notice Get the dependency script for a given dependency name and version string, as the
     * generator inlines it.
     * @param dependencyNameAndVersion The name and version of the dependency
     * to retrieve the script for.
     * @return The dependency's ABX FS file (its gzip bytes), base64 encoded, or empty if the
     * dependency has no ABX FS file. An ES module dependency's file is what the generator inlines
     * for a project whose dependency it is.
     * @dev Reverts if the dependency's ABX FS file is not a gzip file on this chain's ABX FS.
     */
    function getDependencyScript(
        string memory dependencyNameAndVersion
    ) external view returns (string memory) {
        bytes32 abxfsFileCid = dependencyRegistry
            .getDependencyDetailsV2(dependencyNameAndVersion.stringToBytes32())
            .abxfsFileCid;
        if (abxfsFileCid == bytes32(0)) {
            return "";
        }
        (uint256 doc, uint256 end) = InPlaceDocument.open();
        return
            InPlaceDocument.returnDocument(
                doc,
                _appendAbxfsFile(end, abxfsFileCid)
            );
    }

    /**
     * @notice Get the project script for a given core contract address and
     * project ID.
     * @param coreContract The address of the core contract to retrieve
     * the project script from.
     * @param projectId The ID of the project to retrieve the script for.
     * @return The project script stiched together from all of the script chunks as a string.
     * @dev This function will revert if the core contract address is not
     * supported by the DependencyRegistry or if the contract at the address
     * does not implement the IGenArt721CoreProjectScriptV0 or IGenArt721CoreProjectScriptV1.
     */
    function getProjectScript(
        address coreContract,
        uint256 projectId
    ) external view returns (string memory) {
        ProjectScriptSource memory source = _getProjectScriptSource(
            coreContract,
            projectId
        );
        (uint256 doc, uint256 end) = InPlaceDocument.open();
        return
            InPlaceDocument.returnDocument(
                doc,
                _appendProjectScript(end, source)
            );
    }

    /**
     * @notice Get the data URI for the HTML for a given token (e.g. data:text/html;base64,[html])
     * @param coreContract The address of the core contract the token belongs to.
     * @param tokenId The ID of the token to retrieve the HTML for.
     * @return The data URI for the HTML for the token.
     */
    function getTokenHtmlBase64EncodedDataUri(
        address coreContract,
        uint256 tokenId
    ) external view returns (string memory) {
        (uint256 doc, uint256 end) = _writeTokenDocument(
            _getTokenDocument(coreContract, tokenId)
        );
        return
            InPlaceDocument.returnBase64DataUri(
                doc,
                end,
                HTML_BASE64_DATA_URI_PREFIX,
                HTML_BASE64_DATA_URI_PREFIX_LENGTH
            );
    }

    /**
     * @notice Get the HTML for a given token.
     * @param coreContract The address of the core contract the token belongs to.
     * @param tokenId The ID of the token to retrieve the HTML for.
     * @return The HTML for the token.
     */
    function getTokenHtml(
        address coreContract,
        uint256 tokenId
    ) external view returns (string memory) {
        (uint256 doc, uint256 end) = _writeTokenDocument(
            _getTokenDocument(coreContract, tokenId)
        );
        return InPlaceDocument.returnDocument(doc, end);
    }

    /**
     * @notice Gets summary of details of how on-chain a project is.
     * @param coreContract The core contract address to query.
     * @param projectId The project ID to query.
     * @return dependencyFullyOnChain Whether the project's dependency is fully on-chain.
     * @return injectsDecentralizedStorageNetworkAssets Whether the project injects decentralized storage network assets.
     * @return hasOffChainFlexDepRegDependencies True if the project uses flex assets of type ART_BLOCKS_DEPENDENCY_REGISTRY
     * that are not fully on-chain; false otherwise.
     * @return offChainContent Content the project loads from off chain when its token renders,
     * beyond its dependency and Flex assets, which this contract cannot see in its script: a
     * bitmask recorded in the dependency registry after reviewing a rendered token (1: IPFS or
     * Arweave content not declared as Flex assets, 2: other web hosts, 4: live data, by design).
     * Zero when none is recorded. See IDependencyRegistryV0.getProjectOffChainContent.
     */
    function getOnChainStatus(
        address coreContract,
        uint256 projectId
    )
        external
        view
        returns (
            bool dependencyFullyOnChain,
            bool injectsDecentralizedStorageNetworkAssets,
            bool hasOffChainFlexDepRegDependencies,
            uint8 offChainContent
        )
    {
        // get dependency name and version
        bytes32 dependencyNameAndVersion = dependencyRegistry
            .getDependencyNameAndVersionForProject(coreContract, projectId)
            .stringToBytes32();
        dependencyFullyOnChain = _getIsDependencyOnChain(
            dependencyNameAndVersion,
            true
        );

        // iterate over project's flex dependencies to check if they are fully on-chain
        if (_getIsFlex(coreContract)) {
            // @dev all flex (V2, V3) contracts have the function projectExternalAssetDependencyCount()
            uint256 externalAssetDependencyCount = IGenArt721CoreContractV3_Engine_Flex(
                    coreContract
                ).projectExternalAssetDependencyCount({_projectId: projectId});
            for (uint256 i = 0; i < externalAssetDependencyCount; i++) {
                // get external asset dependency with data
                IGenArt721CoreContractV3_Engine_Flex.ExternalAssetDependencyWithData
                    memory externalAssetDependencyWithData = _getProjectExternalAssetDependencyByIndex({
                        coreContract: coreContract,
                        projectId: projectId,
                        index: i
                    });
                // if ipfs or arweave, label injectsDecentralizedStorageNetworkAssets as true
                if (
                    externalAssetDependencyWithData.dependencyType ==
                    IGenArt721CoreContractV3_Engine_Flex
                        .ExternalAssetDependencyType
                        .IPFS ||
                    externalAssetDependencyWithData.dependencyType ==
                    IGenArt721CoreContractV3_Engine_Flex
                        .ExternalAssetDependencyType
                        .ARWEAVE
                ) {
                    // if any dependency is IPFS or ARWEAVE, label injectsDecentralizedStorageNetworkAssets as true
                    injectsDecentralizedStorageNetworkAssets = true;
                } else if (
                    externalAssetDependencyWithData.dependencyType ==
                    IGenArt721CoreContractV3_Engine_Flex
                        .ExternalAssetDependencyType
                        .ART_BLOCKS_DEPENDENCY_REGISTRY
                ) {
                    // get the bytes representation of the dependencyRegistryAsset
                    bytes32 currentDependencyNameAndVersion = externalAssetDependencyWithData
                            .cid
                            .stringToBytes32();
                    bool currentDependencyFullyOnChain = _getIsDependencyOnChain(
                            currentDependencyNameAndVersion,
                            false
                        );
                    if (!(currentDependencyFullyOnChain)) {
                        // return (true, true, true);
                        // // if any dependency is not fully on-chain, label usesDependencyRegistryFlexAssetsNotFullyOnChain as true
                        hasOffChainFlexDepRegDependencies = true;
                    }
                }
            }
        }

        // content the project loads from off chain beyond the above, as recorded in the registry
        offChainContent = dependencyRegistry.getProjectOffChainContent(
            coreContract,
            projectId
        );

        // @dev all return values previously populated or remain at initial values of false
    }

    /**
     * @notice Append a dependency's ABX FS file, base64 encoded (the payload of the gzip data URI
     * the generator inlines), to the document ending at `end`, copied straight from
     * FileDataReader's return data.
     * @param end The document's end (see InPlaceDocument).
     * @param abxfsFileCid CID of the dependency's gzip-codec ABX FS file.
     * @return The document's new end.
     * @dev Reverts if `abxfsFileCid` is not a gzip-codec file on this chain's ABX FS (the
     * registry checks both when a CID is set; ABX FS content is permanent), or with the
     * FileDataReader's own error if the read fails.
     * @dev FileDataReader returns canonical `abi.encode(mimeType, codec, outputHash, base64)`: a
     * four-word head whose fourth word is the offset of `base64`, which is length-prefixed. The
     * offset and length are bounds-checked against the returned size before anything is copied.
     * The call data is written at `end`, where the file's base64 then goes.
     */
    function _appendAbxfsFile(
        uint256 end,
        bytes32 abxfsFileCid
    ) internal view returns (uint256) {
        address reader = address(ABXFS_FILE_DATA_READER);
        bytes4 selector = IAbxfsFileDataReader.readFileDataBase64.selector;
        bytes32 gzipCodec = AbxfsCanonical.GZIP_CODEC;
        bytes32 codec;
        bool wellFormed;
        assembly ("memory-safe") {
            // readFileDataBase64(abxfsFileCid, type(uint256).max, type(uint256).max)
            mstore(end, selector)
            mstore(add(end, 0x04), abxfsFileCid)
            mstore(add(end, 0x24), not(0))
            mstore(add(end, 0x44), not(0))
            if iszero(staticcall(gas(), reader, end, 0x64, 0, 0)) {
                returndatacopy(end, 0, returndatasize())
                revert(end, returndatasize())
            }
            let size := returndatasize()
            // head: [mimeType offset, codec, outputHash, base64 offset]
            if gt(size, 0x7f) {
                returndatacopy(0, 0x20, 0x20)
                codec := mload(0)
                returndatacopy(0, 0x60, 0x20)
                let offset := mload(0)
                if lt(offset, sub(size, 0x1f)) {
                    returndatacopy(0, offset, 0x20)
                    let length := mload(0)
                    if iszero(gt(length, sub(sub(size, offset), 0x20))) {
                        wellFormed := 1
                        if eq(codec, gzipCodec) {
                            returndatacopy(end, add(offset, 0x20), length)
                            end := add(end, length)
                        }
                    }
                }
            }
        }
        require(wellFormed, "ABX FS read malformed");
        require(codec == gzipCodec, "ABX FS file not gzip");
        InPlaceDocument.claim(end);
        return end;
    }

    /**
     * @notice Get the ABX FS file CID the generator inlines a dependency's script from as a
     * classic script, or zero.
     * @dev An ES module dependency is never inlined as a classic script: a gzipped module cannot
     * be loaded from a data URI. As a project's dependency it is reached through an import map
     * instead (see `_getInlinedModuleAbxfsFileCid`).
     * @param dependencyDetails The dependency's details from the dependency registry.
     */
    function _getInlinedAbxfsFileCid(
        IDependencyRegistryV0.DependencyDetails memory dependencyDetails
    ) internal pure returns (bytes32) {
        return
            dependencyDetails.loadAsModule
                ? bytes32(0)
                : dependencyDetails.abxfsFileCid;
    }

    /**
     * @notice Get the ABX FS file CID the generator inlines a project's ES module dependency
     * from, or zero.
     * @dev Non-zero only for a module dependency with an ABX FS file. Its gzip bytes are written
     * inert in the head, and MODULE_LOADER_SCRIPT inflates them and maps the module's name to them
     * with an import map. A module dependency without an ABX FS file keeps the import map pointing
     * at its preferred CDN. Applies to a project's dependency only; a flex dependency registry
     * asset is unchanged.
     * @param dependencyDetails The dependency's details from the dependency registry.
     */
    function _getInlinedModuleAbxfsFileCid(
        IDependencyRegistryV0.DependencyDetails memory dependencyDetails
    ) internal pure returns (bytes32) {
        return
            dependencyDetails.loadAsModule
                ? dependencyDetails.abxfsFileCid
                : bytes32(0);
    }

    /**
     * @notice Find where a project's script is read from, for a given core contract address and
     * project ID, without reading it.
     * @param coreContract The address of the core contract to retrieve
     * the project script from.
     * @param projectId The ID of the project to retrieve the script for.
     * @return source The script's chunks: their bytecode addresses on V3 and later core
     * contracts, their number on older ones.
     * @dev This function will revert if the core contract address is not
     * supported by the DependencyRegistry or if the contract at the address
     * does not implement the IGenArt721CoreProjectScriptV0 or IGenArt721CoreProjectScriptV1.
     * The chunks are read by `_appendProjectScript`.
     */
    function _getProjectScriptSource(
        address coreContract,
        uint256 projectId
    ) internal view returns (ProjectScriptSource memory source) {
        _onlySupportedCoreContract(coreContract);
        source.coreContract = coreContract;
        source.projectId = projectId;

        // @dev Attempt to get project script info from V3 and up core contracts first.
        try
            IGenArt721CoreProjectScriptV1(coreContract).projectScriptDetails(
                projectId
            )
        returns (string memory, string memory, uint256 scriptCount) {
            if (scriptCount == 0) {
                return source;
            }

            source.bytecodeChunks = new address[](scriptCount);

            for (uint256 i = 0; i < scriptCount; i++) {
                source.bytecodeChunks[i] = IGenArt721CoreProjectScriptV1(
                    coreContract
                ).projectScriptBytecodeAddressByIndex(projectId, i);
            }

            return source;
        } catch {
            // Noop try again for older contracts.
        }

        // @dev If we failed to get the project script info try again using the interface
        // for V2 and older core contracts.
        try
            IGenArt721CoreProjectScriptV0(coreContract).projectScriptInfo(
                projectId
            )
        returns (string memory, uint256 scriptCount) {
            source.legacyChunkCount = scriptCount;
            return source;
        } catch {
            revert("Unable to retrieve project script info");
        }
    }

    /**
     * @notice Append a project's script, stitched together from all of its chunks, to the
     * document ending at `end`, each chunk copied straight from return data.
     * @param end The document's end (see InPlaceDocument).
     * @param source The script's chunks, from `_getProjectScriptSource`.
     * @return The document's new end.
     * @dev A V3 core's chunk is read through the universal bytecode storage reader as
     * AddressChunks reads it: the chunk's length from the return data's second word, its bytes
     * from the third, and no revert data if the call fails. An older core's chunks are read with
     * projectScriptByIndex, as a high-level call reads them (see `_appendReturnedString`), and
     * joined in order, which `string.concat` did with a copy of the whole script per chunk.
     */
    function _appendProjectScript(
        uint256 end,
        ProjectScriptSource memory source
    ) internal view returns (uint256) {
        address reader = address(universalBytecodeStorageReader);
        bytes4 readSelector = IBytecodeStorageReader_Base
            .readFromBytecode
            .selector;
        address[] memory bytecodeChunks = source.bytecodeChunks;
        for (uint256 i = 0; i < bytecodeChunks.length; i++) {
            address chunk = bytecodeChunks[i];
            assembly ("memory-safe") {
                // readFromBytecode(chunk), written at the document's end
                mstore(end, readSelector)
                mstore(add(end, 0x04), chunk)
                if iszero(staticcall(gas(), reader, end, 0x24, 0, 0)) {
                    revert(0, 0)
                }
                // the string's length is at 0x20 and its bytes start at 0x40 (ABI spec)
                returndatacopy(0, 0x20, 0x20)
                let length := mload(0)
                returndatacopy(end, 0x40, length)
                end := add(end, length)
            }
            InPlaceDocument.claim(end);
        }

        bytes4 chunkSelector = IGenArt721CoreProjectScriptV0
            .projectScriptByIndex
            .selector;
        address coreContract = source.coreContract;
        uint256 projectId = source.projectId;
        for (uint256 i = 0; i < source.legacyChunkCount; i++) {
            assembly ("memory-safe") {
                // projectScriptByIndex(projectId, i), written at the document's end
                mstore(end, chunkSelector)
                mstore(add(end, 0x04), projectId)
                mstore(add(end, 0x24), i)
            }
            end = _appendReturnedString(end, coreContract, 0x44);
        }
        return end;
    }

    /**
     * @notice Append the gunzip script to the document ending at `end`, copied straight from the
     * universal bytecode storage reader's return data.
     * @param end The document's end (see InPlaceDocument).
     * @return The document's new end.
     */
    function _appendGunzipScript(uint256 end) internal view returns (uint256) {
        address gunzipScript = gunzipScriptBytecodeAddress;
        bytes4 readSelector = IBytecodeStorageReader_Base
            .readFromBytecode
            .selector;
        assembly ("memory-safe") {
            // readFromBytecode(gunzipScriptBytecodeAddress), written at the document's end
            mstore(end, readSelector)
            mstore(add(end, 0x04), gunzipScript)
        }
        return
            _appendReturnedString(
                end,
                address(universalBytecodeStorageReader),
                0x24
            );
    }

    /**
     * @notice Call `target` with the `calldataSize` bytes of call data at `end`, and append the
     * `string` it returns to the document ending at `end`, copied straight from return data.
     * @return The document's new end.
     * @dev Behaves as a high-level call returning `string memory`: a failed call's revert data is
     * forwarded, and return data the ABI decoder refuses (shorter than a word, an offset past
     * 2^64 - 1 or the data, a length past the data) reverts with no data. (For a length of 2^64 or
     * more the decoder panics instead; the contracts read here never return one.)
     */
    function _appendReturnedString(
        uint256 end,
        address target,
        uint256 calldataSize
    ) internal view returns (uint256) {
        assembly ("memory-safe") {
            if iszero(staticcall(gas(), target, end, calldataSize, 0, 0)) {
                returndatacopy(end, 0, returndatasize())
                revert(end, returndatasize())
            }
            let size := returndatasize()
            if lt(size, 0x20) {
                revert(0, 0)
            }
            returndatacopy(0, 0, 0x20)
            let offset := mload(0)
            // the offset is at most 2^64 - 1, so the sum cannot overflow
            if or(gt(offset, 0xffffffffffffffff), gt(add(offset, 0x20), size)) {
                revert(0, 0)
            }
            returndatacopy(0, offset, 0x20)
            let length := mload(0)
            if gt(length, sub(sub(size, offset), 0x20)) {
                revert(0, 0)
            }
            returndatacopy(end, add(offset, 0x20), length)
            end := add(end, length)
        }
        InPlaceDocument.claim(end);
        return end;
    }

    /**
     * @notice Get the isFlex status for a given core contract.
     * @dev uses the existence of preferredIPFSGateway function as indicator for flex contracts.
     * @param coreContract The core contract address to check if it is a flex contract.
     */
    function _getIsFlex(address coreContract) internal view returns (bool) {
        try
            // @dev all flex (V2, V3) contracts have this function, so use as isFlex indicator
            IGenArt721CoreContractV3_Engine_Flex(coreContract)
                .preferredIPFSGateway()
        returns (string memory) {
            // if contract did not revert, interpret it is a flex contract
            return true;
        } catch {
            // if contract reverted, interpret it is not a flex contract
            return false;
        }
    }

    /**
     * @notice Get if a flex contract is a V2 flex contract.
     * Assumes that the core contract is a flex contract.
     * @param flexCoreContract The core contract address to check if it is a V2 flex contract.
     * @return isV2Flex Whether the core contract is a V2 flex contract.
     */
    function _getIsV2Flex(
        address flexCoreContract
    ) internal view returns (bool) {
        // @dev all flex (V2, V3) contracts have the function coreType(),
        // and all V2 flex contracts have the coreType "GenArt721CoreV2_ENGINE_FLEX"
        string memory coreType = IGenArt721CoreContractV3_Engine_Flex(
            flexCoreContract
        ).coreType();
        return
            keccak256(abi.encodePacked(coreType)) ==
            keccak256(abi.encodePacked("GenArt721CoreV2_ENGINE_FLEX"));
    }

    /**
     * @notice Get the external asset dependency for a given project and index.
     * @dev This function handles both V2 and V3 flex contracts, and converts the legacy V2 external asset dependency
     * type to the V3 external asset dependency type, as the V3 type is a superset of the V2 type.
     * @param coreContract The core contract address the project belongs to.
     * @param projectId The ID of the project to retrieve the external asset dependency for.
     * @param index The index of the external asset dependency to retrieve.
     * @return The external asset dependency for the project and index.
     */
    function _getProjectExternalAssetDependencyByIndex(
        address coreContract,
        uint256 projectId,
        uint256 index
    )
        internal
        view
        returns (
            IGenArt721CoreContractV3_Engine_Flex.ExternalAssetDependencyWithData
                memory
        )
    {
        // pre-allocate generic externalAssetDependencyWithData to avoid dynamic memory allocation
        IGenArt721CoreContractV3_Engine_Flex.ExternalAssetDependencyWithData
            memory externalAssetDependencyWithData = IGenArt721CoreContractV3_Engine_Flex
                .ExternalAssetDependencyWithData({
                    cid: "",
                    dependencyType: IGenArt721CoreContractV3_Engine_Flex
                        .ExternalAssetDependencyType
                        .IPFS, // default to IPFS, index 0 of enum
                    bytecodeAddress: address(0),
                    data: ""
                });
        // @dev flex V2 and V3 have different return types for the function projectExternalAssetDependencyByIndex - must branch logic
        // @dev reference change in return type between V2 and V3 here: https://github.com/ArtBlocks/artblocks-contracts/pull/450
        // @dev acknowledge that this could be function input parameter to avoid one call per dependency, but
        // stack to deep error limits memoization opportunity in functions calling this function
        if (_getIsV2Flex(coreContract)) {
            ILegacyGenArt721CoreV2_PBAB_Flex.LegacyExternalAssetDependencyWithoutData
                memory legacyExternalAssetDependencyWithoutData = ILegacyGenArt721CoreV2_PBAB_Flex(
                    coreContract
                ).projectExternalAssetDependencyByIndex({
                        _projectId: projectId,
                        _index: index
                    });
            // populate external asset dependency json object
            externalAssetDependencyWithData
                .cid = legacyExternalAssetDependencyWithoutData.cid;
            // @dev legacy external asset dependency types are a subset of V3 external asset dependency types,
            // so we can safely cast the legacy type to the V3 type
            externalAssetDependencyWithData
                .dependencyType = IGenArt721CoreContractV3_Engine_Flex
                .ExternalAssetDependencyType(
                    uint256(
                        legacyExternalAssetDependencyWithoutData.dependencyType
                    )
                );
            // leave data as empty string - V2 contracts do not support data
        } else {
            externalAssetDependencyWithData = IGenArt721CoreContractV3_Engine_Flex(
                coreContract
            ).projectExternalAssetDependencyByIndex({
                    _projectId: projectId,
                    _index: index
                });
        }
        return externalAssetDependencyWithData;
    }

    /**
     * @notice Get one of a token's external asset dependencies as token data: the text that opens
     * its JSON object, up to and including the opening quote of its `data` value, and the payload
     * whose base64 is that value (empty for no data).
     * @param coreContract The core contract address the project belongs to.
     * @param tokenId The ID of the token to retrieve the external asset dependency for.
     * @param index The index of the external asset dependency to retrieve.
     * @return open The object's text up to its `data` value.
     * @return payload The bytes the `data` value is the base64 of: an ONCHAIN dependency's data, or
     * a web3call contract's parameters as JSON (see `_getWeb3CallParameters`), after `open` ends
     * with `#web3call#`.
     * @return dependencyNameAndVersion An ART_BLOCKS_DEPENDENCY_REGISTRY dependency's name and
     * version, or zero.
     */
    function _getExternalAssetDependencyTokenData(
        address coreContract,
        uint256 tokenId,
        uint256 index
    )
        internal
        view
        returns (
            bytes memory open,
            bytes memory payload,
            bytes32 dependencyNameAndVersion
        )
    {
        IGenArt721CoreContractV3_Engine_Flex.ExternalAssetDependencyWithData
            memory externalAssetDependencyWithData = _getProjectExternalAssetDependencyByIndex({
                coreContract: coreContract,
                projectId: ABHelpers.tokenIdToProjectId(tokenId),
                index: index
            });
        open = abi.encodePacked(
            '{"dependency_type":"',
            _dependencyTypeToString(
                externalAssetDependencyWithData.dependencyType
            ),
            '","cid":"',
            externalAssetDependencyWithData.cid,
            '","data":"'
        );
        if (
            externalAssetDependencyWithData.dependencyType ==
            IGenArt721CoreContractV3_Engine_Flex
                .ExternalAssetDependencyType
                .ONCHAIN
        ) {
            if (
                keccak256(bytes(externalAssetDependencyWithData.data)) ==
                keccak256("#web3call_contract#") // @dev special string indicating a web3call contract
            ) {
                // treat as a web3call contract, inject token parameters based on the web3call contract
                // @dev prefixed with "#web3call#" to indicate that the data should be decoded as a web3call
                // with base64 encoded key/value pairs
                open = abi.encodePacked(open, "#web3call#");
                payload = _getWeb3CallParameters({
                    web3callContract: externalAssetDependencyWithData
                        .bytecodeAddress,
                    coreContract: coreContract,
                    tokenId: tokenId
                });
            } else {
                // @dev typical ONCHAIN dependency, assign data for ONCHAIN dependencies
                payload = bytes(externalAssetDependencyWithData.data);
            }
        } else if (
            externalAssetDependencyWithData.dependencyType ==
            IGenArt721CoreContractV3_Engine_Flex
                .ExternalAssetDependencyType
                .ART_BLOCKS_DEPENDENCY_REGISTRY
        ) {
            // get the bytes representation of the dependencyRegistryAsset
            dependencyNameAndVersion = externalAssetDependencyWithData
                .cid
                .stringToBytes32();
        }
    }

    /**
     * @notice Get the token data for a given token, in pieces (see `TokenData`). The JSON is
     * exactly what JsonStatic wrote: string values unescaped, flex `data` values base64 encoded.
     * @param coreContract The core contract address the token belongs to.
     * @param tokenId The ID of the token to retrieve the data for.
     * @return tokenData The token data, with any dependency registry asset name and versions
     * (zero where an asset is not an ART_BLOCKS_DEPENDENCY_REGISTRY dependency).
     */
    function _getTokenData(
        address coreContract,
        uint256 tokenId
    ) internal view returns (TokenData memory tokenData) {
        bool isFlex = _getIsFlex({coreContract: coreContract});

        bytes memory literal;
        {
            // @dev Attempt to get token hash from V1 and up core contracts first.
            (bytes32 tokenHash, bool isV0CoreContract) = _getTokenHash(
                coreContract,
                tokenId
            );
            // @dev V0 contracts return an array of hashes, with only one hash
            literal = abi.encodePacked(
                '{"tokenId":"',
                Strings.toString(tokenId),
                isV0CoreContract ? bytes('","hashes":["') : bytes('","hash":"'),
                Strings.toHexString(uint256(tokenHash)),
                isV0CoreContract ? bytes('"]') : bytes('"')
            );
        }

        if (!isFlex) {
            tokenData.literals = new bytes[](1);
            tokenData.literals[0] = abi.encodePacked(literal, "}");
            tokenData.dependencyRegistryAssetNameAndVersions = new bytes32[](0);
            return tokenData;
        }

        // @dev all flex (V2, V3) contracts have the functions preferredArweaveGateway(),
        // preferredIPFSGateway() and projectExternalAssetDependencyCount()
        {
            string
                memory preferredIPFSGateway = IGenArt721CoreContractV3_Engine_Flex(
                    coreContract
                ).preferredIPFSGateway();
            tokenData.hasPreferredIPFSGateway =
                bytes(preferredIPFSGateway).length > 0;
            literal = abi.encodePacked(
                literal,
                ',"preferredArweaveGateway":"',
                IGenArt721CoreContractV3_Engine_Flex(coreContract)
                    .preferredArweaveGateway(),
                '","preferredIPFSGateway":"',
                preferredIPFSGateway,
                '","externalAssetDependencies":['
            );
        }
        uint256 externalAssetDependencyCount = IGenArt721CoreContractV3_Engine_Flex(
                coreContract
            ).projectExternalAssetDependencyCount({
                    _projectId: ABHelpers.tokenIdToProjectId(tokenId)
                });
        tokenData.literals = new bytes[](externalAssetDependencyCount + 1);
        tokenData.payloads = new bytes[](externalAssetDependencyCount);
        tokenData.dependencyRegistryAssetNameAndVersions = new bytes32[](
            externalAssetDependencyCount
        );
        for (uint256 i = 0; i < externalAssetDependencyCount; i++) {
            (
                bytes memory open,
                bytes memory payload,
                bytes32 dependencyNameAndVersion
            ) = _getExternalAssetDependencyTokenData({
                    coreContract: coreContract,
                    tokenId: tokenId,
                    index: i
                });
            tokenData.dependencyRegistryAssetNameAndVersions[
                i
            ] = dependencyNameAndVersion;
            literal = abi.encodePacked(literal, i == 0 ? "" : ",", open);
            if (payload.length == 0) {
                literal = abi.encodePacked(literal, '"}');
            } else {
                tokenData.literals[tokenData.payloadCount] = literal;
                tokenData.payloads[tokenData.payloadCount++] = payload;
                literal = '"}';
            }
        }
        tokenData.literals[tokenData.payloadCount] = abi.encodePacked(
            literal,
            "]}"
        );
    }

    /**
     * @notice Adds a part to a token's document.
     * @param document The document, memory reference; modified in place.
     */
    function _pushPart(
        TokenDocument memory document,
        uint256 kind,
        bytes32 abxfsFileCid,
        bytes memory literal
    ) internal pure {
        document.parts[document.partCount++] = DocumentPart({
            kind: kind,
            abxfsFileCid: abxfsFileCid,
            literal: literal
        });
    }

    /**
     * @notice Adds literal text to a token's document.
     * @param document The document, memory reference; modified in place.
     */
    function _pushLiteral(
        TokenDocument memory document,
        bytes memory literal
    ) internal pure {
        _pushPart(document, PART_LITERAL, bytes32(0), literal);
    }

    /**
     * @notice Adds the script tag for a given dependency to a token's document.
     * Assumes the dependency is available on the dependencyRegistry.
     * Inlines the dependency's ABX FS file if it has one - otherwise injects script tag with src
     * pointing to the preferred CDN.
     * @param document The document, memory reference; modified in place.
     * @param dependencyNameAndVersion The name and version of the dependency to add the script for.
     */
    function _pushDependencyScriptTag(
        TokenDocument memory document,
        bytes32 dependencyNameAndVersion
    ) internal view {
        // Get ABX FS file and preferred CDN for the dependency.
        IDependencyRegistryV0.DependencyDetails
            memory dependencyDetails = dependencyRegistry
                .getDependencyDetailsV2(dependencyNameAndVersion);
        string memory preferredCDN = dependencyDetails.preferredCDN;
        bytes32 abxfsFileCid = _getInlinedAbxfsFileCid(dependencyDetails);

        // If not on chain, load the script from the preferred CDN.
        if (abxfsFileCid == bytes32(0)) {
            // If no CDN is available, we don't need to add any tags.
            // Expected for dependencies like "js@na" and "svg@na".
            if (bytes(preferredCDN).length > 0) {
                _pushLiteral(
                    document,
                    abi.encodePacked(
                        '<script type="text/javascript" src="',
                        preferredCDN,
                        '">',
                        SCRIPT_TAG_CLOSE
                    )
                );
            }
        } else {
            // @dev the gunzip script inflates the gzip data URI in the browser
            _pushLiteral(document, GZIP_DATA_URI_SCRIPT_TAG_OPEN);
            _pushPart(document, PART_ABXFS_FILE, abxfsFileCid, "");
            _pushLiteral(document, DATA_URI_SCRIPT_TAG_CLOSE);
        }
    }

    /**
     * @notice Get the parts of the HTML document for a given token, in order, reading nothing
     * large: the ABX FS files, gunzip script and project script are read as the document is
     * written (`_writeTokenDocument`).
     * @param coreContract The core contract address the token belongs to.
     * @param tokenId The ID of the token to retrieve the document for.
     * @return document The token's document.
     */
    function _getTokenDocument(
        address coreContract,
        uint256 tokenId
    ) internal view returns (TokenDocument memory document) {
        _onlySupportedCoreContract(coreContract);

        uint256 projectId = ABHelpers.tokenIdToProjectId(tokenId);
        // This will revert for older contracts that do not have an override set.
        bytes32 dependencyNameAndVersion = dependencyRegistry
            .getDependencyNameAndVersionForProject(coreContract, projectId)
            .stringToBytes32();

        // @dev All rendering directives are prescribed by the dependency registry, so that
        // supporting a new kind of dependency is an admin configuration change rather than a
        // contract upgrade.
        IDependencyRegistryV0.DependencyDetails
            memory dependencyDetails = dependencyRegistry
                .getDependencyDetailsV2(dependencyNameAndVersion);

        // Head
        bytes32[] memory dependencyRegistryAssetNameAndVersions = _pushHead(
            document,
            coreContract,
            tokenId,
            dependencyNameAndVersion,
            dependencyDetails
        );
        for (
            uint256 i = 0;
            i < dependencyRegistryAssetNameAndVersions.length;
            i++
        ) {
            // skip if empty (not a dependency registry asset)
            if (dependencyRegistryAssetNameAndVersions[i] == bytes32(0)) {
                continue;
            }
            // dependency registry scripts go in the head
            _pushDependencyScriptTag(
                document,
                dependencyRegistryAssetNameAndVersions[i]
            );
        }
        _pushLiteral(document, HTML_HEAD_CLOSE_BODY_OPEN);

        // Body
        // Dependency script tag
        // @dev A module dependency is reached through the import map emitted in the head, so
        // emitting a script tag for it here would load the module as a classic script and
        // raise a syntax error on its `export` statements.
        if (!dependencyDetails.loadAsModule) {
            _pushDependencyScriptTag(document, dependencyNameAndVersion);
        }

        // @dev We expect all of our dependencies to be added gzip'd and base64 encoded
        // so we need to include this so we can gunzip them in the browser.
        _pushLiteral(document, DATA_URI_SCRIPT_TAG_OPEN);
        _pushPart(document, PART_GUNZIP_SCRIPT, bytes32(0), "");
        _pushLiteral(document, DATA_URI_SCRIPT_TAG_CLOSE);
        // @dev An ES module dependency inlined from ABX FS is mapped by the loader, which needs the
        // gunzip script above and must run before the project script below.
        if (_getInlinedModuleAbxfsFileCid(dependencyDetails) != bytes32(0)) {
            _pushLiteral(document, MODULE_LOADER_SCRIPT);
        }

        bytes memory canvasTag = _getCanvasTag(
            dependencyNameAndVersion,
            dependencyDetails.canvasTagType
        );
        document.projectScript = _getProjectScriptSource(
            coreContract,
            projectId
        );
        bool canvasAfterProjectScript = dependencyDetails.canvasTagType ==
            IDependencyRegistryV0.CanvasTagType.CanvasAfterProjectScript;
        if (!canvasAfterProjectScript) {
            _pushLiteral(document, canvasTag);
        }
        _pushLiteral(document, _getProjectScriptTagOpen(dependencyDetails));
        _pushPart(document, PART_PROJECT_SCRIPT, bytes32(0), "");
        // @dev A raw HTML document is injected verbatim, with no closing tag.
        _pushLiteral(
            document,
            dependencyDetails.projectScriptTagType ==
                IDependencyRegistryV0.ProjectScriptTagType.RawHtml
                ? bytes("")
                : SCRIPT_TAG_CLOSE
        );
        if (canvasAfterProjectScript) {
            _pushLiteral(document, canvasTag);
        }
        _pushLiteral(document, HTML_BODY_CLOSE);
    }

    /**
     * @notice Allocates a token's document parts and adds the start of its head: the default
     * style, token data, import map and, when the core contract sets a preferred IPFS gateway,
     * the IPFS gateway fallback script.
     * @param document The document, memory reference; modified in place.
     * @return dependencyRegistryAssetNameAndVersions The token's flex dependency registry assets,
     * whose script tags follow in the head (zero for other assets).
     */
    function _pushHead(
        TokenDocument memory document,
        address coreContract,
        uint256 tokenId,
        bytes32 dependencyNameAndVersion,
        IDependencyRegistryV0.DependencyDetails memory dependencyDetails
    )
        internal
        view
        returns (bytes32[] memory dependencyRegistryAssetNameAndVersions)
    {
        // pre-fetch data to properly allocate memory for the document's parts
        TokenData memory tokenData = _getTokenData({
            coreContract: coreContract,
            tokenId: tokenId
        });
        dependencyRegistryAssetNameAndVersions = tokenData
            .dependencyRegistryAssetNameAndVersions;
        // @dev at most 3 parts per external asset dependency (an inlined dependency's tag), 2 per
        // token data payload (the payload and the text after it), and 14 others: this head, the tag
        // closing it, the dependency's tag (3: in the body, or in the head as an inlined ES module's
        // data), the gunzip script's tag (3), the module loader, the canvas tag, the project script's
        // tag (3), and the tag closing the body
        document.parts = new DocumentPart[](
            14 +
                3 *
                dependencyRegistryAssetNameAndVersions.length +
                2 *
                tokenData.payloadCount
        );

        // @dev the token data script closes after the token data, with the import map after it.
        // An ES module dependency cannot be loaded with a plain script tag, and project scripts
        // import it by bare specifier (e.g. `import * as THREE from "three"`). An import map maps
        // that specifier to the dependency's URL, and must appear in the head before any module
        // is loaded.
        // @dev When the core contract sets a preferred IPFS gateway, the IPFS gateway fallback
        // script follows: it reads that gateway from the token data, and must run before the
        // project script makes any request. See IpfsGatewayFallbackScript.sol.
        bytes memory tokenDataClose = abi.encodePacked(
            TOKEN_DATA_SCRIPT_CLOSE,
            _getImportMapTag(dependencyNameAndVersion, dependencyDetails),
            tokenData.hasPreferredIPFSGateway
                ? IPFS_GATEWAY_FALLBACK_SCRIPT
                : bytes("")
        );
        uint256 payloadCount = tokenData.payloadCount;
        // @dev A raw HTML dependency stores a complete HTML document as its project script
        // rather than a JavaScript program. Such a document must be injected verbatim -
        // wrapping it in a script tag both breaks HTML parsing (the document's own
        // "</script>" terminates the wrapper early) and is semantically wrong, since markup
        // inside a script tag is never rendered.
        // @dev The default style reset is omitted for raw HTML documents, which supply
        // their own document-level styling. This matches Art Blocks' hosted generator.
        _pushLiteral(
            document,
            abi.encodePacked(
                HTML_HEAD_OPEN,
                dependencyDetails.projectScriptTagType ==
                    IDependencyRegistryV0.ProjectScriptTagType.RawHtml
                    ? bytes("")
                    : STYLE_TAG,
                TOKEN_DATA_SCRIPT_OPEN,
                tokenData.literals[0],
                payloadCount == 0 ? tokenDataClose : bytes("")
            )
        );
        for (uint256 i = 0; i < payloadCount; i++) {
            _pushPart(document, PART_BASE64, bytes32(0), tokenData.payloads[i]);
            _pushLiteral(
                document,
                i + 1 == payloadCount
                    ? abi.encodePacked(
                        tokenData.literals[i + 1],
                        tokenDataClose
                    )
                    : tokenData.literals[i + 1]
            );
        }
        // @dev An ES module dependency with an ABX FS file is mapped to it by MODULE_LOADER_SCRIPT
        // in place of the import map above: its gzip bytes go here, inert.
        bytes32 moduleAbxfsFileCid = _getInlinedModuleAbxfsFileCid(
            dependencyDetails
        );
        if (moduleAbxfsFileCid != bytes32(0)) {
            _pushLiteral(
                document,
                abi.encodePacked(
                    MODULE_DATA_SCRIPT_TAG_OPEN,
                    _getDependencyName(dependencyNameAndVersion),
                    MODULE_DATA_SCRIPT_TAG_OPEN_END
                )
            );
            _pushPart(document, PART_ABXFS_FILE, moduleAbxfsFileCid, "");
            _pushLiteral(document, SCRIPT_TAG_CLOSE);
        }
    }

    /**
     * @notice Writes a token's document into one buffer at the end of memory, reading each large
     * part into its place.
     * @param document The token's document, from `_getTokenDocument`.
     * @return doc The document (see InPlaceDocument).
     * @return end The document's end.
     */
    function _writeTokenDocument(
        TokenDocument memory document
    ) internal view returns (uint256 doc, uint256 end) {
        (doc, end) = InPlaceDocument.open();
        // @dev nothing below allocates memory while the document is open
        for (uint256 i = 0; i < document.partCount; i++) {
            DocumentPart memory part = document.parts[i];
            if (part.kind == PART_LITERAL) {
                end = InPlaceDocument.appendBytes(end, part.literal);
            } else if (part.kind == PART_ABXFS_FILE) {
                end = _appendAbxfsFile(end, part.abxfsFileCid);
            } else if (part.kind == PART_GUNZIP_SCRIPT) {
                end = _appendGunzipScript(end);
            } else if (part.kind == PART_BASE64) {
                end = _writeBase64(end, part.literal);
                InPlaceDocument.claim(end);
            } else {
                end = _appendProjectScript(end, document.projectScript);
            }
        }
    }

    /**
     * @dev Helper function to get token hash with fallback support
     * @return tokenHash The hash for the token
     * @return isV0CoreContract Whether the contract is a V0 core contract
     */
    function _getTokenHash(
        address coreContract,
        uint256 tokenId
    ) private view returns (bytes32 tokenHash, bool isV0CoreContract) {
        // Try V1+ contracts first
        try
            IGenArt721CoreTokenHashProviderV1(coreContract).tokenIdToHash(
                tokenId
            )
        returns (bytes32 hash) {
            if (hash != bytes32(0)) {
                return (hash, false);
            }
        } catch {}

        // Fallback to V0 contracts
        try
            IGenArt721CoreTokenHashProviderV0(coreContract).showTokenHashes(
                tokenId
            )
        returns (bytes32[] memory hashes) {
            require(hashes[0] != bytes32(0), "Invalid token hash");
            return (hashes[0], true);
        } catch {
            revert("Unable to retrieve token hash");
        }
    }

    /**
     * @dev Helper function to check if a dependency is on chain: it has an ABX FS file, which the
     * generator inlines. A project's ES module dependency is inlined through an import map; as a
     * flex dependency registry asset, an ES module is loaded from its CDN, so is not on chain.
     * @param dependencyNameAndVersion The name and version of the dependency to check.
     * @param isProjectDependency Whether it is the project's dependency, not a flex asset.
     */
    function _getIsDependencyOnChain(
        bytes32 dependencyNameAndVersion,
        bool isProjectDependency
    ) internal view returns (bool availableOnChain) {
        // special case for the script types that load no library ("js@na", "svg@na", "custom@na"
        // and "js-legacy@na") - consider fully on chain
        if (
            dependencyNameAndVersion == JS_AT_NA_BYTES32 ||
            dependencyNameAndVersion == SVG_AT_NA_BYTES32 ||
            dependencyNameAndVersion == CUSTOM_AT_NA_BYTES32 ||
            dependencyNameAndVersion == JS_LEGACY_AT_NA_BYTES32
        ) {
            return true;
        }
        // query dependency registry for on-chain status
        IDependencyRegistryV0.DependencyDetails
            memory dependencyDetails = dependencyRegistry
                .getDependencyDetailsV2(dependencyNameAndVersion);
        return
            _getInlinedAbxfsFileCid(dependencyDetails) != bytes32(0) ||
            (isProjectDependency &&
                _getInlinedModuleAbxfsFileCid(dependencyDetails) != bytes32(0));
    }

    /**
     * @dev Helper function to get the web3call parameters for a given token.
     * Assumes the contract supports the IWeb3Call interface.
     * @param web3callContract The address of the contract to call.
     * @param coreContract The address of the core contract.
     * @param tokenId The ID of the token.
     * @return json The web3call parameters for the token as a JSON object, keys and values encoded
     * as base64 strings: `{"<key>":"<value>",...}`, as JsonStatic wrote it. The token data holds
     * its base64. Written once, into a buffer allocated to its exact length.
     */
    function _getWeb3CallParameters(
        address web3callContract,
        address coreContract,
        uint256 tokenId
    ) internal view returns (bytes memory json) {
        // get the onchain data for the contract
        IWeb3Call.TokenParam[] memory tokenParams = IWeb3Call(web3callContract)
            .getTokenParams({coreContract: coreContract, tokenId: tokenId});
        uint256 tokenParamsLength = tokenParams.length;
        // braces, and a comma between each pair
        uint256 length = tokenParamsLength == 0 ? 2 : tokenParamsLength + 1;
        for (uint256 i = 0; i < tokenParamsLength; i++) {
            // "<key>":"<value>"
            length +=
                5 +
                _base64Length(bytes(tokenParams[i].key).length) +
                _base64Length(bytes(tokenParams[i].value).length);
        }
        uint256 ptr;
        uint256 end;
        assembly ("memory-safe") {
            json := mload(0x40)
            mstore(json, length)
            ptr := add(json, 0x20)
            end := add(ptr, length)
            mstore(0x40, and(add(end, 0x1f), not(0x1f)))
        }
        // @dev nothing below allocates memory: each part is written at `ptr`
        ptr = _writeByte(ptr, "{");
        for (uint256 i = 0; i < tokenParamsLength; i++) {
            // @dev the key is base64 encoded too, to handle any special characters
            ptr = _writeByte(ptr, '"');
            ptr = _writeBase64(ptr, bytes(tokenParams[i].key));
            ptr = _writeShort(ptr, '":"', 3);
            ptr = _writeBase64(ptr, bytes(tokenParams[i].value));
            ptr = _writeByte(ptr, '"');
            if (i + 1 < tokenParamsLength) {
                ptr = _writeByte(ptr, ",");
            }
        }
        ptr = _writeByte(ptr, "}");
        assert(ptr == end);
    }

    /// @dev The length of the base64 (RFC 4648, padded) of `size` bytes.
    function _base64Length(uint256 size) internal pure returns (uint256) {
        return 4 * ((size + 2) / 3);
    }

    /**
     * @dev Writes the first `length` (at most 32) bytes of `text` at `ptr`, and returns the
     * address after them. Writes a whole word: the rest of it is zeros, which the next part writes
     * over. Unlike `InPlaceDocument.appendBytes`, it leaves the free memory pointer alone, so it
     * can write inside an allocated buffer.
     */
    function _writeShort(
        uint256 ptr,
        bytes32 text,
        uint256 length
    ) internal pure returns (uint256) {
        assembly ("memory-safe") {
            mstore(ptr, text)
        }
        return ptr + length;
    }

    /**
     * @dev Writes one byte at `ptr`, and returns the address after it.
     */
    function _writeByte(uint256 ptr, bytes1 b) internal pure returns (uint256) {
        assembly ("memory-safe") {
            mstore8(ptr, shr(248, b))
        }
        return ptr + 1;
    }

    /**
     * @dev Writes the base64 (RFC 4648, padded) of `data` at `ptr`, and returns its end. Writes up
     * to 64 bytes of junk past the end, which the next part writes over (see InPlaceDocument).
     * `data` must be allocated before `ptr`'s buffer, so that the two do not overlap.
     * @dev `InPlaceDocument.encodeBase64` reads whole words, and the bytes after the data feed its
     * last characters, so the word after `data` is zeroed while it is encoded, then restored.
     */
    function _writeBase64(
        uint256 ptr,
        bytes memory data
    ) internal pure returns (uint256) {
        uint256 size = data.length;
        if (size == 0) {
            return ptr;
        }
        uint256 src;
        uint256 after_;
        uint256 saved;
        assembly ("memory-safe") {
            src := add(data, 0x20)
            after_ := add(src, size)
            saved := mload(after_)
            mstore(after_, 0)
        }
        InPlaceDocument.encodeBase64(src, size, ptr);
        assembly ("memory-safe") {
            mstore(after_, saved)
        }
        return ptr + _base64Length(size);
    }

    /**
     * @dev Helper function to extract the dependency name preceding the "@" separator.
     * @param dependencyNameAndVersion Dependency identifier of the form "name@version".
     * @return The dependency name, e.g. "three" for "three@0.167.0".
     */
    function _getDependencyName(
        bytes32 dependencyNameAndVersion
    ) internal pure returns (bytes memory) {
        uint atSignIndex;
        for (uint i = 0; i < dependencyNameAndVersion.length; i++) {
            if (dependencyNameAndVersion[i] == "@") {
                atSignIndex = i;
                break;
            }
        }

        bytes memory nameBeforeAt = new bytes(atSignIndex);
        for (uint i = 0; i < atSignIndex; i++) {
            nameBeforeAt[i] = dependencyNameAndVersion[i];
        }
        return nameBeforeAt;
    }

    /**
     * @dev Helper function to build the opening tag wrapping a project's script.
     * @param dependencyDetails Details of the project's dependency, prescribing how the
     * project script must be injected.
     * @return The opening tag, or an empty value when the script is raw HTML.
     */
    function _getProjectScriptTagOpen(
        IDependencyRegistryV0.DependencyDetails memory dependencyDetails
    ) internal pure returns (bytes memory) {
        IDependencyRegistryV0.ProjectScriptTagType tagType = dependencyDetails
            .projectScriptTagType;
        if (tagType == IDependencyRegistryV0.ProjectScriptTagType.RawHtml) {
            return bytes("");
        }
        if (tagType == IDependencyRegistryV0.ProjectScriptTagType.Module) {
            return bytes('<script type="module">');
        }
        if (tagType == IDependencyRegistryV0.ProjectScriptTagType.SpecialType) {
            return
                abi.encodePacked(
                    "<script type='",
                    dependencyDetails.projectScriptSpecialType,
                    "'>"
                );
        }
        return bytes("<script>");
    }

    /**
     * @dev Helper function to get an import map tag, which maps a module dependency's
     * bare specifier (its name) to the URL the module is served from. Empty for
     * dependencies that are not loaded as modules, and for a module with an ABX FS file, which
     * MODULE_LOADER_SCRIPT maps at runtime.
     * @param dependencyNameAndVersion Dependency identifier of the form "name@version".
     * @param dependencyDetails Details of the dependency.
     * @return The import map tag, or empty.
     */
    function _getImportMapTag(
        bytes32 dependencyNameAndVersion,
        IDependencyRegistryV0.DependencyDetails memory dependencyDetails
    ) internal pure returns (bytes memory) {
        // @dev a module with an ABX FS file is mapped at runtime by MODULE_LOADER_SCRIPT
        if (
            !dependencyDetails.loadAsModule ||
            dependencyDetails.abxfsFileCid != bytes32(0)
        ) {
            return "";
        }

        return
            abi.encodePacked(
                '<script type="importmap">{"imports":{"',
                _getDependencyName(dependencyNameAndVersion),
                '":"',
                dependencyDetails.preferredCDN,
                '"}}',
                SCRIPT_TAG_CLOSE
            );
    }

    /**
     * @dev Helper function to get a canvas tag or nothing, per the dependency's
     * registry-prescribed canvas requirement.
     * @param dependencyNameAndVersion Dependency identifier, used to name the canvas element.
     * @param canvasTagType Whether a canvas is required.
     * @return The canvas tag, or empty.
     */
    function _getCanvasTag(
        bytes32 dependencyNameAndVersion,
        IDependencyRegistryV0.CanvasTagType canvasTagType
    ) internal pure returns (bytes memory) {
        if (canvasTagType != IDependencyRegistryV0.CanvasTagType.NoCanvasTag) {
            return
                abi.encodePacked(
                    "<canvas id='",
                    _getDependencyName(dependencyNameAndVersion),
                    "-canvas'></canvas>"
                );
        }
        return "";
    }

    function _dependencyTypeToString(
        IGenArt721CoreContractV3_Engine_Flex.ExternalAssetDependencyType dependencyType
    ) internal pure returns (string memory) {
        if (
            dependencyType ==
            IGenArt721CoreContractV3_Engine_Flex
                .ExternalAssetDependencyType
                .IPFS
        ) {
            return "IPFS";
        } else if (
            dependencyType ==
            IGenArt721CoreContractV3_Engine_Flex
                .ExternalAssetDependencyType
                .ARWEAVE
        ) {
            return "ARWEAVE";
        } else if (
            dependencyType ==
            IGenArt721CoreContractV3_Engine_Flex
                .ExternalAssetDependencyType
                .ONCHAIN
        ) {
            return "ONCHAIN";
        } else if (
            dependencyType ==
            IGenArt721CoreContractV3_Engine_Flex
                .ExternalAssetDependencyType
                .ART_BLOCKS_DEPENDENCY_REGISTRY
        ) {
            return "ART_BLOCKS_DEPENDENCY_REGISTRY";
        } else {
            return "UNKNOWN"; // never expected to happen
        }
    }
}
