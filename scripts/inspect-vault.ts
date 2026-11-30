import { createHash } from "node:crypto";
import { Connection, PublicKey, type AccountInfo } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, unpackAccount, unpackMint } from "@solana/spl-token";

const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const explorer = (address: PublicKey) => `https://explorer.solana.com/address/${address.toBase58()}?cluster=devnet`;

function verify(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function accountData(info: AccountInfo<Buffer> | null, program: PublicKey, name: string, minSize: number) {
  verify(info?.owner.equals(program), `${name} тиісті бағдарламаға тиесілі болуы керек.`);
  const discriminator = createHash("sha256").update(`account:${name}`).digest().subarray(0, 8);
  verify(info.data.length >= minSize && info.data.subarray(0, 8).equals(discriminator), `${name} деректері сәйкес келмейді.`);
  return info.data;
}

function pubkey(data: Buffer, field: number) {
  return new PublicKey(data.subarray(8 + field * 32, 8 + (field + 1) * 32));
}

async function main() {
  const [programArg, mintArg, ownerArg] = process.argv.slice(2);
  if (!programArg || !mintArg || !ownerArg) {
    throw new Error("Қолдану: yarn inspect-vault <PROGRAM_ID> <TOKEN_MINT> <USER_PUBLIC_KEY>");
  }
  const program = new PublicKey(programArg);
  const mint = new PublicKey(mintArg);
  const owner = new PublicKey(ownerArg);
  function derive(seed: string, ...addresses: PublicKey[]) {
    return PublicKey.findProgramAddressSync([Buffer.from(seed), ...addresses.map((address) => address.toBuffer())], program);
  }

  const [vault, vaultBump] = derive("vault", mint);
  const [store] = derive("vault_tokens", mint);
  const [shareMint] = derive("share_mint", mint);
  const [card, cardBump] = derive("user_card", vault, owner);
  const rpc = new Connection(process.env.DEVNET_RPC || "https://api.devnet.solana.com", "confirmed");
  verify(await rpc.getGenesisHash() === GENESIS, "RPC Solana Devnet желісіне тиесілі болуы керек.");
  const { context, value: [vaultInfo, storeInfo, shareInfo, cardInfo] } =
    await rpc.getMultipleAccountsInfoAndContext([vault, store, shareMint, card]);

  const data = accountData(vaultInfo, program, "VaultState", 153);
  verify(pubkey(data, 1).equals(mint) && pubkey(data, 2).equals(store) && pubkey(data, 3).equals(shareMint)
    && data[152] === vaultBump, "VaultState ішіндегі адрестер немесе bump PDA есебімен сәйкес келмейді.");

  const holding = unpackAccount(store, storeInfo, TOKEN_PROGRAM_ID);
  verify(holding.owner.equals(vault) && holding.mint.equals(mint), "Токен қоймасының иесі немесе mint қате.");
  const shares = unpackMint(shareMint, shareInfo, TOKEN_PROGRAM_ID);
  verify(shares.mintAuthority?.equals(vault), "Үлес токенін шығару құқығы vault PDA-да болуы керек.");

  const personal = accountData(cardInfo, program, "UserCard", 89);
  verify(pubkey(personal, 0).equals(vault) && pubkey(personal, 1).equals(owner)
    && personal[88] === cardBump, "UserCard басқа vault немесе басқа әмиянға тиесілі.");

  console.table([
    { account: "VaultState", explorer: explorer(vault) },
    { account: "Token store", explorer: explorer(store) },
    { account: "Share mint", explorer: explorer(shareMint) },
    { account: "UserCard", explorer: explorer(card) },
  ]);
  console.log("Slot:", context.slot);
  console.log("Тексерілді: 4 PDA, қойманың токен иесі, үлес шығару құқығы, карточка иесі.");
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
