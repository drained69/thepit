import "@fhevm/hardhat-plugin";
import "@nomicfoundation/hardhat-chai-matchers";
import "@nomicfoundation/hardhat-ethers";
import "@nomicfoundation/hardhat-verify";
import "@typechain/hardhat";
import "hardhat-deploy";
import "hardhat-gas-reporter";
import type { HardhatUserConfig } from "hardhat/config";
import { subtask, vars } from "hardhat/config";
import { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } from "hardhat/builtin-tasks/task-names";
import "solidity-coverage";

import "./tasks/accounts";

// Offline / firewalled environments: set SOLCJS=1 to compile with the solc-js build from npm
// instead of downloading a native compiler from binaries.soliditylang.org.
if (process.env.SOLCJS === "1") {
  subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, async (args: { solcVersion: string }, _hre, runSuper) => {
    if (args.solcVersion !== "0.8.27") return runSuper();
    const compilerPath = require.resolve("solc/soljson.js");
    return { compilerPath, isSolcJs: true, version: args.solcVersion, longVersion: "0.8.27+commit.40a35a09" };
  });
}

// Run 'npx hardhat vars setup' to see the list of variables that need to be set

const MNEMONIC: string = vars.get("MNEMONIC", "test test test test test test test test test test test junk");
const INFURA_API_KEY: string = vars.get("INFURA_API_KEY", "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz");

// Sepolia signers: a private key (`npx hardhat vars set PRIVATE_KEY`, plus optionally PRIVATE_KEY_2 for the
// duel smoke test's second player) takes precedence over the MNEMONIC.
const withPrefix = (k: string) => (k.startsWith("0x") ? k : `0x${k}`);
const SEPOLIA_ACCOUNTS = vars.has("PRIVATE_KEY")
  ? [vars.get("PRIVATE_KEY"), ...(vars.has("PRIVATE_KEY_2") ? [vars.get("PRIVATE_KEY_2")] : [])].map(withPrefix)
  : { mnemonic: MNEMONIC, path: "m/44'/60'/0'/0/", count: 10 };

const config: HardhatUserConfig = {
  defaultNetwork: "hardhat",
  namedAccounts: {
    deployer: 0,
  },
  etherscan: {
    // One Etherscan key for every chain (Etherscan API v2; the per-network v1 keys no longer work).
    apiKey: vars.get("ETHERSCAN_API_KEY", ""),
  },
  gasReporter: {
    currency: "USD",
    enabled: process.env.REPORT_GAS ? true : false,
    excludeContracts: [],
  },
  networks: {
    hardhat: {
      accounts: {
        mnemonic: MNEMONIC,
      },
      chainId: 31337,
    },
    anvil: {
      accounts: {
        mnemonic: MNEMONIC,
        path: "m/44'/60'/0'/0/",
        count: 10,
      },
      chainId: 31337,
      url: "http://localhost:8545",
    },
    sepolia: {
      accounts: SEPOLIA_ACCOUNTS,
      chainId: 11155111,
      // Any Sepolia RPC: `npx hardhat vars set SEPOLIA_RPC_URL` overrides the Infura default.
      url: vars.get(
        "SEPOLIA_RPC_URL",
        vars.has("INFURA_API_KEY")
          ? `https://sepolia.infura.io/v3/${INFURA_API_KEY}`
          : "https://ethereum-sepolia-rpc.publicnode.com",
      ),
    },
  },
  paths: {
    artifacts: "./artifacts",
    cache: "./cache",
    sources: "./contracts",
    tests: "./test",
  },
  solidity: {
    version: "0.8.27",
    settings: {
      metadata: {
        // Not including the metadata hash
        // https://github.com/paulrberg/hardhat-template/issues/31
        bytecodeHash: "none",
      },
      // Disable the optimizer when debugging
      // https://hardhat.org/hardhat-network/#solidity-optimizer-support
      optimizer: {
        enabled: true,
        runs: 800,
      },
      evmVersion: "cancun",
    },
  },
  typechain: {
    outDir: "types",
    target: "ethers-v6",
  },
};

export default config;
