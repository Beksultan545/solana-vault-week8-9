import { PublicKey } from "@solana/web3.js";
import market from "./vault-config.json";
import demo from "./vault-demo-config.json";
import idl from "./idl/simple_vault.json";

export const IS_DEMO = new URLSearchParams(globalThis.location?.search).get("vault") === "demo";
const selected = IS_DEMO ? demo : market;
export const RPC_URL: string = import.meta.env.VITE_RPC_URL || market.rpcUrl;
export const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const PROGRAM_ID = new PublicKey(idl.address);
export const POOL_ID = new PublicKey(market.poolId);
export const VAULT_CONFIGURED = selected.tokenMint !== "" && selected.programId === idl.address;
export const TOKEN_MINT = VAULT_CONFIGURED ? new PublicKey(selected.tokenMint) : PublicKey.default;
export const TOKEN_SYMBOL: string = selected.tokenSymbol;
export const EXPLORER = (kind: "tx" | "address", id: string) =>
  `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;
