import { ethers } from "hardhat";
import { constants } from "ethers";
import { expect } from "chai";
import { expectRevert } from "@openzeppelin/test-helpers";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";
import { setupEngineFactory } from "../../../util/fixtures";

import { Logger } from "@ethersproject/logger";
// hide nuisance logs about event overloading
Logger.setLogLevel(Logger.levels.ERROR);

import { revertMessages } from "./constants";
import { DEFAULT_BASE_URI } from "../../../util/constants";

const TARGET_TYPE = "EngineFactoryV0";

describe(`EngineFactoryV0 Configure`, async function () {
  async function _beforeEach() {
    // deploy new Engine factory
    const config = await loadFixture(setupEngineFactory);
    return config;
  }

  describe("Deployment", function () {
    // @dev This runs in a test, not in the describe body. Mocha does not await a describe
    // callback, so awaiting there ran this fixture and these deployments in the background
    // during the first tests of the run. Two setupEngineFactory runs then overlapped, both
    // writing the same shared config. When this file ran first, its own first test failed
    // ("Ownable: caller is not the owner") and later tests hung. Nothing awaited the assertions,
    // and none could pass as written: three deployments omitted constructor arguments, and
    // Ownable refuses a zero owner before the factory's own check.
    it("reverts if a required address is zero", async function () {
      const config = await loadFixture(_beforeEach);
      const engineFactory = await ethers.getContractFactory(TARGET_TYPE);
      const args = [
        config.engineImplementation.address,
        config.engineFlexImplementation.address,
        config.coreRegistry.address,
        config.accounts.deployer.address,
        DEFAULT_BASE_URI,
        config.universalReader.address,
      ];
      const withZeroAt = (index: number) =>
        args.map((arg, i) => (i === index ? constants.AddressZero : arg));
      // reverts if owner address is null (Ownable refuses it first)
      await expect(
        engineFactory.connect(config.accounts.deployer).deploy(...withZeroAt(3))
      )
        .to.be.revertedWithCustomError(engineFactory, "OwnableInvalidOwner")
        .withArgs(constants.AddressZero);
      // reverts if the engine implementation, engine flex implementation or core registry
      // address is null
      for (const index of [0, 1, 2]) {
        await expectRevert(
          engineFactory
            .connect(config.accounts.deployer)
            .deploy(...withZeroAt(index)),
          revertMessages.onlyNonZeroAddress
        );
      }
    });
  });

  describe("abandon", async function () {
    it("allows deployer to abandon factory", async function () {
      const config = await loadFixture(_beforeEach);
      await config?.engineFactory?.connect(config.accounts.deployer).abandon();
    });

    it("does not allow non-deployer to abandon factory", async function () {
      const config = await loadFixture(_beforeEach);
      await expect(config.engineFactory.connect(config.accounts.user).abandon())
        .to.be.revertedWithCustomError(
          config.engineFactory,
          "OwnableUnauthorizedAccount"
        )
        .withArgs(config.accounts.user.address);
    });

    it("does not allow deployer to abandon factory more than once", async function () {
      const config = await loadFixture(_beforeEach);
      await config?.engineFactory?.connect(config.accounts.deployer).abandon();
      // abandon a second time
      await expectRevert(
        config?.engineFactory?.connect(config.accounts.deployer).abandon(),
        revertMessages.factoryAbandoned
      );
    });
  });

  describe("updateDefaultBaseURIHost", async function () {
    it("reverts if not called by owner", async function () {
      const config = await loadFixture(_beforeEach);
      await expect(
        config.engineFactory
          .connect(config.accounts.user)
          .updateDefaultBaseURIHost("https://token.artblocks.io/1/")
      )
        .to.be.revertedWithCustomError(
          config.engineFactory,
          "OwnableUnauthorizedAccount"
        )
        .withArgs(config.accounts.user.address);
    });

    it("reverts if empty string", async function () {
      const config = await loadFixture(_beforeEach);
      await expectRevert(
        config.engineFactory
          .connect(config.accounts.deployer)
          .updateDefaultBaseURIHost(""),
        revertMessages.onlyNonEmptyString
      );
    });

    it("updates defaultBaseURIHost", async function () {
      const config = await loadFixture(_beforeEach);
      const newBaseURIHost = "https://token.artblocks.io/1/";
      await config.engineFactory
        .connect(config.accounts.deployer)
        .updateDefaultBaseURIHost(newBaseURIHost);
      const updatedBaseURIHost =
        await config.engineFactory.defaultBaseURIHost();
      expect(updatedBaseURIHost).to.equal(newBaseURIHost);
    });

    it("updates to chain-id namespaced URI", async function () {
      const config = await loadFixture(_beforeEach);
      // update to mainnet chain-id namespaced URI
      const mainnetBaseURIHost = "https://token.artblocks.io/1/";
      await config.engineFactory
        .connect(config.accounts.deployer)
        .updateDefaultBaseURIHost(mainnetBaseURIHost);
      expect(await config.engineFactory.defaultBaseURIHost()).to.equal(
        mainnetBaseURIHost
      );
      // update again to arbitrum chain-id namespaced URI
      const arbitrumBaseURIHost = "https://token.artblocks.io/42161/";
      await config.engineFactory
        .connect(config.accounts.deployer)
        .updateDefaultBaseURIHost(arbitrumBaseURIHost);
      expect(await config.engineFactory.defaultBaseURIHost()).to.equal(
        arbitrumBaseURIHost
      );
    });

    it("emits DefaultBaseURIHostUpdated event", async function () {
      const config = await loadFixture(_beforeEach);
      const newBaseURIHost = "https://token.artblocks.io/1/";
      await expect(
        config.engineFactory
          .connect(config.accounts.deployer)
          .updateDefaultBaseURIHost(newBaseURIHost)
      )
        .to.emit(config.engineFactory, "DefaultBaseURIHostUpdated")
        .withArgs(newBaseURIHost);
    });
  });
});
