import { mountAdminActions } from "./admin-actions.js";
import "./polyfills.js";
import "./style.css";
import { Program } from "@coral-xyz/anchor";
import { Connection, PublicKey } from "@solana/web3.js";
import idl from "./vault-idl.json";
import demoConfig from "./demo-config.json";
import { mountVaultActions } from "./vault-actions.js";

const $ = (id) => document.getElementById(id);
const text = (id, value) => { $(id).textContent = value; };
const rpc = new Connection("https://api.devnet.solana.com", "confirmed");
const program = new Program(idl, { connection: rpc });
const isDemo = new URLSearchParams(location.search).get("vault") === "demo";
const vault = new PublicKey(isDemo ? demoConfig.vault : "3JFxgMBnD95HxZif9xR1DQM6EZ2Ve7BcWs2y2paD9kit");
const tokenProgram = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ataProgram = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const pda = (seed, key) => PublicKey.findProgramAddressSync(
  [new TextEncoder().encode(seed), key.toBytes()], program.programId,
)[0];
const pair = pda("pair", vault);
const position = pda("position", pair);
const explorer = (key) => `https://explorer.solana.com/address/${key}?cluster=devnet`;
const phantom = () => window.phantom?.solana;
const ata = (owner, mint) => PublicKey.findProgramAddressSync(
  [owner.toBytes(), tokenProgram.toBytes(), mint.toBytes()], ataProgram,
)[0];

$("vault-link").href = explorer(vault);
let owner;
let refreshId = 0;

async function amount(address) {
  if (!(await rpc.getAccountInfo(address))) return "0";
  return (await rpc.getTokenAccountBalance(address)).value.uiAmountString;
}

async function refresh() {
  const request = ++refreshId;
  const wallet = owner;
  $("refresh").disabled = true;
  text("status", "Devnet деректері жүктелуде…");
  try {
    const [state, pairState, active] = await Promise.all([
      program.account.vaultState.fetch(vault),
      program.account.pairState.fetchNullable(pair),
      program.account.positionRecord.fetchNullable(position),
    ]);
    const [asset, quote, supply, userA, userShares, sol] = await Promise.all([
      amount(state.reserve),
      pairState ? amount(pairState.quoteReserve) : "—",
      rpc.getTokenSupply(state.shareMint),
      wallet ? amount(ata(wallet, state.assetMint)) : "—",
      wallet ? amount(ata(wallet, state.shareMint)) : "—",
      wallet ? rpc.getBalance(wallet) : null,
    ]);
    if (request !== refreshId) return;
    text("reserve-a", asset);
    text("reserve-b", quote);
    text("supply", supply.value.uiAmountString);
    text("position", active
      ? `Белсенді позиция: тик ${active.lowerTick} → ${active.upperTick}`
      : "Ашық позиция жоқ");
    const link = $("position-link");
    link.hidden = !active;
    if (active) link.href = explorer(active.personalPosition);
    text("user-a", userA);
    text("user-shares", userShares);
    text("user-sol", sol === null ? "—" : (sol / 1e9).toFixed(4));
    text("status", "Devnet деректері жаңарды.");
  } catch (error) {
    if (request === refreshId) text("status", `Devnet деректерін оқу қатесі: ${error.message}`);
  } finally {
    if (request === refreshId) $("refresh").disabled = false;
  }
}

function selectWallet(key) {
  owner = key ? new PublicKey(key.toString()) : undefined;
  text("address", owner ? owner.toBase58() : "Балансыңды көру үшін Phantom қос.");
  text("wallet", owner ? "Ажырату" : "Phantom қосу");
  for (const id of ["user-a", "user-shares", "user-sol"]) text(id, "—");
  return refresh();
}

$("wallet").addEventListener("click", async () => {
  const wallet = phantom();
  if (!wallet?.isPhantom) {
    text("status", "Браузерде Phantom кеңейтімін қос.");
    return;
  }
  try {
    if (owner) {
      await wallet.disconnect();
      if (owner) await selectWallet();
    } else {
      const result = await wallet.connect();
      if (!owner?.equals(result.publicKey)) await selectWallet(result.publicKey);
    }
  } catch (error) {
    text("status", `Phantom: ${error.message}`);
  }
});

phantom()?.on("accountChanged", selectWallet);
phantom()?.on("disconnect", () => selectWallet());
$("refresh").addEventListener("click", refresh);
refresh();

if (isDemo) {
  $("vault-actions").hidden = false;
  mountVaultActions({ rpc, program, vault, pair, ata, tokenProgram, ataProgram, phantom, refresh });
}

if (!isDemo) {
  mountAdminActions({
    rpc, program, vault, pair, positionRecord: position,
    tokenProgram, ataProgram, phantom, refresh,
  });
}
