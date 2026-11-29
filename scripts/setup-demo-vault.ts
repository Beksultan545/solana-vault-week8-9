import * as anchor from "@coral-xyz/anchor";
import { createMint } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import idl from "../app/src/idl/simple_vault.json";
import demo from "../app/src/vault-demo-config.json";
import type { SimpleVault } from "../app/src/idl/simple_vault";
import { devnetConnection, errorText, loadAdmin } from "./devnet";

const configPath = path.join(__dirname, "..", "app", "src", "vault-demo-config.json");

async function main() {
  const admin = loadAdmin();
  const connection = await devnetConnection();
  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(admin), { commitment: "confirmed" });
  const program = new anchor.Program<SimpleVault>(idl as SimpleVault, provider);
  const programId = program.programId.toBase58();
  if (!(await connection.getAccountInfo(program.programId))?.executable) {
    throw new Error("Программа " + programId + " не найдена на devnet.");
  }
  if (demo.tokenMint && (demo.admin !== admin.publicKey.toBase58() || demo.programId !== programId)) {
    throw new Error("Используйте devnet-кошелёк, который создавал этот демо-vault.");
  }

  const tokenMint = demo.tokenMint
    ? new PublicKey(demo.tokenMint)
    : await createMint(connection, admin, admin.publicKey, null, 6);
  if (!demo.tokenMint) {
    // Сохраняем mint до initialize_vault, чтобы повторная попытка использовала тот же mint.
    const config = { programId, tokenMint: tokenMint.toBase58(), tokenSymbol: "TOKEN_A", admin: admin.publicKey.toBase58() };
    const pending = configPath + ".tmp";
    fs.writeFileSync(pending, JSON.stringify(config, null, 2) + "\n");
    fs.renameSync(pending, configPath);
  }

  const vaultState = PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), tokenMint.toBuffer()], program.programId,
  )[0];
  const state = await program.account.vaultState.fetchNullable(vaultState);
  if (!state) {
    const signature = await program.methods.initializeVault()
      .accountsPartial({ tokenMint, admin: admin.publicKey, vaultState }).rpc();
    console.log("Initialize:", "https://explorer.solana.com/tx/" + signature + "?cluster=devnet");
  } else if (!state.admin.equals(admin.publicKey)) {
    throw new Error("Администратор демо-vault не совпадает с текущим кошельком.");
  }
  console.log("TOKEN_A:", tokenMint.toBase58());
  console.log("Vault:", "https://explorer.solana.com/address/" + vaultState.toBase58() + "?cluster=devnet");
  console.log("Сайт:", "http://localhost:5173/?vault=demo");
}

main().catch((error) => {
  console.error(errorText(error));
  process.exitCode = 1;
});
