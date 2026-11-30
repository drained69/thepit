import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";

/** Embers bankroll minted to ThePit so it can pay out stakes (3x on a Victory). */
const BANKROLL = 1_000_000n;

const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy, execute } = hre.deployments;

  const embers = await deploy("Embers", { from: deployer, args: [deployer], log: true });
  const pit = await deploy("ThePit", { from: deployer, args: [embers.address], log: true });
  const duel = await deploy("ThePitDuel", { from: deployer, args: [embers.address], log: true });

  if (hre.network.name === "hardhat") {
    // The in-process network has no FHEVM coprocessor, so FHE calls (like this encrypted mint) cannot run.
    console.log("Skipping the Embers bankroll mint: use `npx hardhat node` + `--network localhost`, or Sepolia.");
  } else if (embers.newlyDeployed || pit.newlyDeployed) {
    await execute("Embers", { from: deployer, log: true }, "mint", pit.address, BANKROLL);
  }
  console.log(`Embers contract: ${embers.address}`);
  console.log(`ThePit contract: ${pit.address}`);
  console.log(`ThePitDuel contract: ${duel.address}`);
};
export default func;
func.id = "deploy_thepit_v2";
func.tags = ["ThePit", "Embers", "ThePitDuel"];
