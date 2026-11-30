const assert = require("node:assert/strict");
const fs = require("node:fs");
const Decimal = require("decimal.js");
const { AnchorProvider } = require("@coral-xyz/anchor");
const { Keypair, PublicKey, SystemProgram, Transaction } = require("@solana/web3.js");
const {
  TOKEN_PROGRAM_ID, MINT_SIZE, getMint, unpackAccount, getAssociatedTokenAddressSync,
  createInitializeMint2Instruction, createAssociatedTokenAccountIdempotentInstruction,
  createMintToCheckedInstruction,
} = require("@solana/spl-token");
const {
  ClmmConfigLayout, ClmmInstrument, DEVNET_PROGRAM_ID, PoolInfoLayout,
  SqrtPriceMath, getPdaAmmConfigId, getPdaPoolId,
} = require("@raydium-io/raydium-sdk-v2");

async function main() {
  const saved = JSON.parse(fs.readFileSync(".anchor/week8-own-devnet.json", "utf8"));
  const provider = AnchorProvider.local("https://api.devnet.solana.com", {
    commitment: "confirmed", preflightCommitment: "confirmed",
  });
  const rpc = provider.connection;
  assert.equal(await rpc.getGenesisHash(), "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
  const owner = provider.wallet.publicKey;
  assert.equal(owner.toBase58(), saved.admin);

  const tokenA = new PublicKey(saved.assetMint);
  const tokenBKey = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(
    fs.readFileSync(".anchor/week11-own-mint-b.json", "utf8"),
  )));
  const tokenB = tokenBKey.publicKey;
  const programId = DEVNET_PROGRAM_ID.CLMM_PROGRAM_ID;
  const ammConfigId = getPdaAmmConfigId(programId, 0).publicKey;
  const [mint0, mint1] = [tokenA, tokenB].sort((a, b) => Buffer.compare(a.toBuffer(), b.toBuffer()));
  const pool = getPdaPoolId(programId, ammConfigId, mint0, mint1).publicKey;

  const configInfo = await rpc.getAccountInfo(ammConfigId);
  assert.ok(configInfo?.owner.equals(programId), "Raydium конфигурациясы табылмады");
  const config = ClmmConfigLayout.decode(configInfo.data);
  assert.equal(config.tickSpacing, 60);
  assert.equal(config.tradeFeeRate, 2500);

  let signature;
  if (!(await rpc.getAccountInfo(pool))) {
    const mint = await getMint(rpc, tokenA);
    assert.ok(mint.mintAuthority?.equals(owner));
    const decimals = mint.decimals;
    const ataA = getAssociatedTokenAddressSync(tokenA, owner);
    const ataB = getAssociatedTokenAddressSync(tokenB, owner);
    const [mintBInfo, accountA, accountB] = await rpc.getMultipleAccountsInfo([tokenB, ataA, ataB]);

    const tx = new Transaction();
    if (!mintBInfo) {
      const lamports = await rpc.getMinimumBalanceForRentExemption(MINT_SIZE);
      tx.add(
        SystemProgram.createAccount({
          fromPubkey: owner, newAccountPubkey: tokenB,
          space: MINT_SIZE, lamports, programId: TOKEN_PROGRAM_ID,
        }),
        createInitializeMint2Instruction(tokenB, decimals, owner, null),
      );
    } else {
      const existing = await getMint(rpc, tokenB);
      assert.ok(existing.mintAuthority?.equals(owner) && existing.decimals === decimals);
    }

    const target = 100n * 10n ** BigInt(decimals);
    for (const [mintAddress, ata, info] of [[tokenA, ataA, accountA], [tokenB, ataB, accountB]]) {
      if (!info) tx.add(createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, mintAddress));
      const balance = info ? unpackAccount(ata, info).amount : 0n;
      if (balance < target) tx.add(createMintToCheckedInstruction(
        mintAddress, ata, owner, target - balance, decimals,
      ));
    }

    const sdkMint = (key) => ({
      address: key.toBase58(), programId: TOKEN_PROGRAM_ID.toBase58(), decimals,
    });
    const { instructions } = await ClmmInstrument.createPoolInstructions({
      connection: rpc, programId, owner, ammConfigId,
      mintA: sdkMint(mint0), mintB: sdkMint(mint1),
      initialPriceX64: SqrtPriceMath.priceToSqrtPriceX64(new Decimal(1), decimals, decimals),
      extendMintAccount: [],
    });
    tx.add(...instructions);
    signature = await provider.sendAndConfirm(tx, mintBInfo ? [] : [tokenBKey]);
  } else {
    const recent = await rpc.getSignaturesForAddress(pool, { limit: 10 });
    for (const item of recent.filter((entry) => entry.err === null)) {
      const tx = await rpc.getParsedTransaction(item.signature, { maxSupportedTransactionVersion: 0 });
      if (tx?.meta?.logMessages?.some((line) => line === "Program log: Instruction: CreatePool")) {
        signature = item.signature;
        break;
      }
    }
  }

  assert.ok(signature, "Пулды ашқан транзакция табылмады");
  const info = await rpc.getAccountInfo(pool);
  assert.ok(info?.owner.equals(programId));
  const state = PoolInfoLayout.decode(info.data);
  assert.ok(state.mintA.equals(mint0) && state.mintB.equals(mint1) && state.ammConfig.equals(ammConfigId));

  fs.writeFileSync(".anchor/week11-own-pool.json", JSON.stringify({
    tokenA, tokenB, pool, programId, ammConfigId, signature, tickSpacing: state.tickSpacing,
  }, null, 2) + "\n");
  console.log("TOKEN_A", tokenA.toBase58());
  console.log("TOKEN_B", tokenB.toBase58());
  console.log("Pool — https://explorer.solana.com/address/" + pool + "?cluster=devnet");
  console.log("Pool tx — https://explorer.solana.com/tx/" + signature + "?cluster=devnet");
  console.log("WEEK 11 POOL PASS");
}

main().catch((error) => {
  console.error(error.message, error.cause?.code ?? "");
  process.exitCode = 1;
});
