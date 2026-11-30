const assert = require("node:assert/strict");
const fs = require("node:fs");
const { AnchorProvider, BN, Program } = require("@coral-xyz/anchor");
const {
  ComputeBudgetProgram, Keypair, PublicKey, SystemProgram,
  SYSVAR_RENT_PUBKEY, TransactionMessage, VersionedTransaction,
} = require("@solana/web3.js");
const {
  ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID,
  getAccount, getAssociatedTokenAddressSync,
} = require("@solana/spl-token");
const {
  DEVNET_PROGRAM_ID, PoolInfoLayout, PositionInfoLayout, TickUtils,
  getPdaExBitmapAccount, getPdaPersonalPositionAddress,
  getPdaProtocolPositionAddress, getPdaTickArrayAddress,
} = require("@raydium-io/raydium-sdk-v2");

const read = (path) => JSON.parse(fs.readFileSync(path, "utf8"));
const explorer = (path) => "https://explorer.solana.com/" + path + "?cluster=devnet";

async function main() {
  const send = process.argv[2] === "--open";
  assert.ok(send || process.argv.length === 2, "Параметр: --open");
  const saved = read(".anchor/week8-own-devnet.json");
  const savedPool = read(".anchor/week11-own-pool.json");
  const idl = read("target/idl/simple_vault.json");
  assert.equal(idl.address, saved.programId);
  assert.equal(saved.assetMint, savedPool.tokenA);

  const provider = AnchorProvider.local("https://api.devnet.solana.com", {
    commitment: "confirmed", preflightCommitment: "confirmed",
  });
  const rpc = provider.connection;
  assert.equal(await rpc.getGenesisHash(), "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
  const admin = provider.wallet.publicKey;
  assert.equal(admin.toBase58(), saved.admin);

  const program = new Program(idl, provider);
  const clmmProgram = DEVNET_PROGRAM_ID.CLMM_PROGRAM_ID;
  const vault = new PublicKey(saved.vault);
  const reserve = new PublicKey(saved.reserve);
  const assetMint = new PublicKey(saved.assetMint);
  const quoteMint = new PublicKey(savedPool.tokenB);
  const pool = new PublicKey(savedPool.pool);
  const pda = (seed, key) => PublicKey.findProgramAddressSync(
    [Buffer.from(seed), key.toBuffer()], program.programId,
  )[0];
  const pair = pda("pair", vault);
  const quoteReserve = pda("quote_reserve", vault);
  const positionRecord = pda("position", pair);

  const active = await program.account.positionRecord.fetchNullable(positionRecord);
  if (active) {
    console.log("Белсенді позиция —", explorer("address/" + active.personalPosition));
    throw new Error("Vault-та позиция ашылып қойған.");
  }

  const [config, poolInfo, beforeA, beforeB] = await Promise.all([
    program.account.pairState.fetch(pair), rpc.getAccountInfo(pool),
    getAccount(rpc, reserve), getAccount(rpc, quoteReserve),
  ]);
  assert.ok(config.pool.equals(pool) && config.quoteReserve.equals(quoteReserve));
  assert.ok(poolInfo?.owner.equals(clmmProgram));
  const state = PoolInfoLayout.decode(poolInfo.data);
  assert.deepEqual(
    [state.mintA.toBase58(), state.mintB.toBase58()].sort(),
    [assetMint.toBase58(), quoteMint.toBase58()].sort(),
  );

  const spacing = state.tickSpacing;
  const center = Math.floor(state.tickCurrent / spacing) * spacing;
  const lower = center - spacing;
  const upper = center + 2 * spacing;
  const previous = read(".anchor/week13-rebalance-old.json");
  const closed = read(".anchor/week13-rebalance-close.json");
  assert.equal(closed.personalPosition, previous.personalPosition);
  assert.ok(lower <= state.tickCurrent && state.tickCurrent < upper);
  assert.ok(lower !== previous.lower || upper !== previous.upper,
    "Жаңа позицияның диапазоны ескі диапазонмен бірдей");
  const lowerStart = TickUtils.getTickArrayStartIndexByTick(lower, spacing);
  const upperStart = TickUtils.getTickArrayStartIndexByTick(upper, spacing);
  const maxAsset = new BN(150);
  const maxQuote = new BN(30);
  assert.ok(beforeA.amount >= 150n && beforeB.amount >= 30n, "Vault балансы жеткіліксіз");

  const nft = Keypair.generate();
  const nftMint = nft.publicKey;
  const nftAccount = getAssociatedTokenAddressSync(nftMint, vault, true, TOKEN_2022_PROGRAM_ID);
  const personalPosition = getPdaPersonalPositionAddress(clmmProgram, nftMint).publicKey;
  const common = {
    admin, vault, pair, positionRecord, assetMint, quoteMint, reserve, quoteReserve, pool,
    poolFirst: state.vaultA, poolSecond: state.vaultB, nftMint, nftAccount, personalPosition,
    protocolPosition: getPdaProtocolPositionAddress(clmmProgram, pool, lower, upper).publicKey,
    lowerTickArray: getPdaTickArrayAddress(clmmProgram, pool, lowerStart).publicKey,
    upperTickArray: getPdaTickArrayAddress(clmmProgram, pool, upperStart).publicKey,
    bitmap: getPdaExBitmapAccount(clmmProgram, pool).publicKey,
    systemProgram: SystemProgram.programId, tokenProgram: TOKEN_PROGRAM_ID,
    token2022Program: TOKEN_2022_PROGRAM_ID, clmmProgram,
  };
  const open = await program.methods.openPosition(
    lower, upper, lowerStart, upperStart, maxAsset, maxQuote, false,
  ).accountsStrict({
    ...common, rent: SYSVAR_RENT_PUBKEY, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
  }).instruction();

  const manage = {
    ...common, memoProgram: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
  };
  const collect = await program.methods.collectFees().accountsStrict(manage).instruction();
  const close = await program.methods.closePosition(new BN(0), new BN(0))
    .accountsStrict(manage).instruction();

  async function transaction(instructions, units) {
    const recent = await rpc.getLatestBlockhash("confirmed");
    const message = new TransactionMessage({
      payerKey: admin, recentBlockhash: recent.blockhash,
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ...instructions],
    }).compileToV0Message();
    return { recent, tx: new VersionedTransaction(message) };
  }

  console.log("Ағымдағы тик —", state.tickCurrent);
  console.log("Позиция диапазоны —", lower, "→", upper);
  const { tx: cycle } = await transaction([open, collect, close], 950000);
  const simulation = (await rpc.simulateTransaction(cycle, {
    commitment: "confirmed", replaceRecentBlockhash: true, sigVerify: false,
  })).value;
  assert.equal(simulation.err, null, JSON.stringify(simulation.logs?.slice(-24)));
  console.log("WEEK 13 NEW POSITION SIM PASS");
  if (!send) return;

  const { recent, tx } = await transaction([open], 500000);
  tx.sign([nft]);
  const signed = await provider.wallet.signTransaction(tx);
  const signature = await rpc.sendRawTransaction(signed.serialize(), {
    preflightCommitment: "confirmed", skipPreflight: false, maxRetries: 3,
  });
  console.log("Позиция ашу транзакциясы —", explorer("tx/" + signature));

  let confirmed = false;
  for (let attempt = 0; attempt < 90; attempt += 1) {
    const { value: [status] } = await rpc.getSignatureStatuses([signature], {
      searchTransactionHistory: true,
    });
    if (status?.err) throw new Error(JSON.stringify(status.err));
    if (["confirmed", "finalized"].includes(status?.confirmationStatus)) {
      confirmed = true;
      break;
    }
    if (await rpc.getBlockHeight("confirmed") > recent.lastValidBlockHeight) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  assert.ok(confirmed, "Транзакция күйін жоғарыдағы Explorer сілтемесінен тексер");

  const [record, positionInfo, nftBalance, afterA, afterB] = await Promise.all([
    program.account.positionRecord.fetch(positionRecord), rpc.getAccountInfo(personalPosition),
    getAccount(rpc, nftAccount, "confirmed", TOKEN_2022_PROGRAM_ID),
    getAccount(rpc, reserve), getAccount(rpc, quoteReserve),
  ]);
  assert.ok(record.personalPosition.equals(personalPosition));
  assert.ok(positionInfo?.owner.equals(clmmProgram));
  const position = PositionInfoLayout.decode(positionInfo.data);
  assert.ok(position.poolId.equals(pool) && position.nftMint.equals(nftMint));
  assert.ok(!position.liquidity.isZero());
  assert.ok(nftBalance.owner.equals(vault) && nftBalance.amount === 1n);
  assert.equal(position.tickLower, lower);
  assert.equal(position.tickUpper, upper);

  console.log("Vault жұмсаған TOKEN_A (raw) —", (beforeA.amount - afterA.amount).toString());
  console.log("Vault жұмсаған TOKEN_B (raw) —", (beforeB.amount - afterB.amount).toString());
  console.log("Позиция —", personalPosition.toBase58());
  console.log("NFT иесі —", nftBalance.owner.toBase58());
  console.log("Өтімділік —", position.liquidity.toString());
  fs.writeFileSync(".anchor/week13-rebalance-new.json", JSON.stringify({
    signature, personalPosition, positionRecord, nftMint, nftAccount, lower, upper,
  }, null, 2) + "\n");
  console.log("WEEK 13 NEW POSITION OPEN PASS");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
