// Regression check: the shipped solo client against a wallet RPC that, like a load-balanced public node, answers
// reads from one block behind for a while after each transaction. Without care the client reads "no game yet" and
// asks the relayer to decrypt empty handles. It must still show the new game and the new turn.
//   npx hardhat run scripts/e2e/lagging-rpc.ts --network localhost
import { JsonRpcProvider, JsonRpcSigner, Contract, getAddress } from "ethers";
import { deployments, fhevm, network } from "hardhat";
import { abi, loadFrontend, quiet } from "./lib";

class LaggingProvider extends JsonRpcProvider {
  stale = 0;
  async send(method: string, params: unknown[]) {
    if (method === "eth_sendTransaction") {
      const r = await super.send(method, params);
      this.stale = 8; // the next 8 reads come from the block before
      return r;
    }
    if (this.stale > 0 && (method === "eth_call" || method === "eth_blockNumber")) {
      this.stale--;
      const head = Number(await super.send("eth_blockNumber", []));
      if (method === "eth_blockNumber") return "0x" + (head - 1).toString(16);
      const p = [...params];
      p[1] = "0x" + (head - 1).toString(16);
      return super.send(method, p);
    }
    return super.send(method, params);
  }
}

/** A node account no other end-to-end run uses. */
const ACCOUNT = Number(process.env.ACCOUNT ?? 9);

async function main() {
  await fhevm.initializeCLIApi();
  const provider = new LaggingProvider("http://127.0.0.1:8545", undefined, { cacheTimeout: -1, batchMaxCount: 1 });
  const accounts: string[] = await provider.send("eth_accounts", []);
  const signer = new JsonRpcSigner(provider, accounts[ACCOUNT]);
  const { SepoliaBackend } = loadFrontend();
  const pit = (await deployments.get("ThePit")).address;
  const emb = (await deployments.get("Embers")).address;
  const b = new SepoliaBackend(pit);
  Object.assign(b, {
    signer,
    user: getAddress(accounts[ACCOUNT]),
    pit: new Contract(pit, abi("ThePit"), signer),
    embers: new Contract(emb, abi("Embers"), signer),
    embersAddress: getAddress(emb),
    fhe: fhevm,
    eth: network.provider,
  });
  const s = await b.start({ r: 5, c: 2 }, 7, 5, 1, quiet);
  console.log("\nSolo client with a wallet RPC one block behind");
  console.log("  start:", JSON.stringify(s.mine), "throne", JSON.stringify(s.hq), "turn", s.turn);
  if (s.turn !== 0 || s.mine[0].r !== 5 || s.mine[0].s !== 7 || s.mine[1].s !== 5)
    throw new Error("wrong game state after start");
  const n = await b.play(1, 0, quiet);
  console.log("  play: turn", n.turn);
  if (n.turn !== 1) throw new Error("stale turn after play");
  console.log("Lagging-RPC end-to-end OK\n");
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
