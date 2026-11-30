const assert = require("node:assert/strict");
const { AnchorProvider, Program, Wallet } = require("@coral-xyz/anchor");
const { createMint, getAccount, getMint, TOKEN_PROGRAM_ID } = require("@solana/spl-token");
const {
  ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL,
  PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY,
} = require("@solana/web3.js");
const idl = require("../target/idl/simple_vault.json");

async function main() {
  const connection = new Connection("http://127.0.0.1:18899", "confirmed");
  const admin = Keypair.generate();
  const user = Keypair.generate();

  for (const wallet of [admin, user]) {
    const tx = await connection.requestAirdrop(wallet.publicKey, LAMPORTS_PER_SOL);
    const result = await connection.confirmTransaction(tx, "confirmed");
    assert.equal(result.value.err, null);
  }

  const provider = new AnchorProvider(connection, new Wallet(admin), {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  const program = new Program(idl, provider);
  const assetMint = await createMint(connection, admin, admin.publicKey, null, 2);
  const pda = (name, ...keys) => PublicKey.findProgramAddressSync(
    [Buffer.from(name), ...keys.map((key) => key.toBuffer())], program.programId,
  )[0];

  async function openVault(owner) {
    const vault = pda("vault", owner.publicKey, assetMint);
    const reserve = pda("reserve", vault);
    const shareMint = pda("shares", vault);
    await program.methods.initializeVault().accountsStrict({
      admin: owner.publicKey, assetMint, vault, reserve, shareMint,
      systemProgram: SystemProgram.programId,
      tokenProgram: TOKEN_PROGRAM_ID,
      rent: SYSVAR_RENT_PUBKEY,
    }).signers([owner]).rpc();

    const state = await program.account.vaultState.fetch(vault);
    const reserveAccount = await getAccount(connection, reserve);
    const shares = await getMint(connection, shareMint);
    assert.ok(state.admin.equals(owner.publicKey));
    assert.ok(state.assetMint.equals(assetMint));
    assert.ok(state.reserve.equals(reserve) && state.shareMint.equals(shareMint));
    assert.ok(state.totalTokens.isZero() && state.totalShares.isZero());
    assert.ok(reserveAccount.owner.equals(vault) && reserveAccount.mint.equals(assetMint));
    assert.ok(shares.mintAuthority?.equals(vault) && shares.decimals === 2);
    return { vault, reserve, shareMint };
  }

  const first = await openVault(admin);
  const second = await openVault(user);
  assert.ok(!first.vault.equals(second.vault));

  const card = pda("card", first.vault, user.publicKey);
  const createCard = () => program.methods.createUserCard().accountsStrict({
    vault: first.vault, user: user.publicKey, card, systemProgram: SystemProgram.programId,
  }).signers([user]);
  await createCard().rpc();

  const record = await program.account.userCard.fetch(card);
  assert.ok(record.owner.equals(user.publicKey) && record.vault.equals(first.vault));
  assert.ok(record.tokensDeposited.isZero() && record.sharesReceived.isZero());
  await assert.rejects(
    () => createCard().preInstructions([
      ComputeBudgetProgram.setComputeUnitLimit({ units: 120_000 }),
    ]).rpc(),
    /already in use/i,
  );

  console.table({
    vault: first.vault.toBase58(),
    reserve: first.reserve.toBase58(),
    shareMint: first.shareMint.toBase58(),
    userCard: card.toBase58(),
  });
  console.log("WEEK 8 LOCALNET PASS");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
