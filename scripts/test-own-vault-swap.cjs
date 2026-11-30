const assert = require("node:assert/strict");
const fs = require("node:fs");
const Decimal = require("decimal.js");
const { AnchorProvider, Program, BN } = require("@coral-xyz/anchor");
const {
  ComputeBudgetProgram, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction,
} = require("@solana/web3.js");
const { getAccount, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } = require("@solana/spl-token");
const { Raydium, DEV_API_URLS, DEVNET_PROGRAM_ID, PoolUtils } = require("@raydium-io/raydium-sdk-v2");

const read = (path) => JSON.parse(fs.readFileSync(path, "utf8"));
const explorer = (signature) => "https://explorer.solana.com/tx/" + signature + "?cluster=devnet";
const memoProgram = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

async function confirm(rpc, signature, lastValidBlockHeight) {
  for (let attempt = 0; attempt < 90; attempt += 1) {
    const { value: [status] } = await rpc.getSignatureStatuses([signature], { searchTransactionHistory: true });
    if (status?.err) throw new Error(JSON.stringify(status.err));
    if (["confirmed", "finalized"].includes(status?.confirmationStatus)) return;
    if ((await rpc.getBlockHeight("confirmed")) > lastValidBlockHeight) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("Транзакция күйін Explorer-ден тексер: " + explorer(signature));
}

async function main() {
  const send = process.argv[2] === "--send";
  assert.ok(send || process.argv.length === 2, "Қолдау көрсетілетін параметр: --send");
  const saved = read(".anchor/week8-own-devnet.json");
  const savedPool = read(".anchor/week11-own-pool.json");
  const idl = read("target/idl/simple_vault.json");
  assert.equal(idl.address, saved.programId);
  assert.equal(savedPool.tokenA, saved.assetMint);
  const provider = AnchorProvider.local("https://api.devnet.solana.com", {
    commitment: "confirmed", preflightCommitment: "confirmed",
  });
  const rpc = provider.connection;
  assert.equal(await rpc.getGenesisHash(), "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
  const admin = provider.wallet.publicKey;
  assert.equal(admin.toBase58(), saved.admin);
  const program = new Program(idl, provider);
  const vault = new PublicKey(saved.vault);
  const assetMint = new PublicKey(saved.assetMint);
  const quoteMint = new PublicKey(savedPool.tokenB);
  const reserve = new PublicKey(saved.reserve);
  const pool = new PublicKey(savedPool.pool);
  const clmmProgram = DEVNET_PROGRAM_ID.CLMM_PROGRAM_ID;
  assert.equal(savedPool.programId, clmmProgram.toBase58());
  const derive = (seed) => PublicKey.findProgramAddressSync(
    [Buffer.from(seed), vault.toBuffer()], program.programId,
  )[0];
  const pair = derive("pair");
  const [positionRecord] = PublicKey.findProgramAddressSync(
    [Buffer.from("position"), pair.toBuffer()], program.programId,
  );
  const quoteReserve = derive("quote_reserve");
  const prior = await rpc.getAccountInfo(pair);
  if (prior?.data.length) {
    const history = await rpc.getSignaturesForAddress(pair, { limit: 5 });
    for (const item of history) console.log("Pair tx —", explorer(item.signature), item.err ?? "OK");
    throw new Error("Pair бұрын ашылған. Бұл сценарий бірінші swap-ты бір рет орындайды.");
  }
  const balanceBefore = (await getAccount(rpc, reserve)).amount;
  const amountIn = new BN(100);
  assert.ok(balanceBefore >= BigInt(amountIn.toString()));

  const raydium = await Raydium.load({
    connection: rpc, cluster: "devnet",
    disableFeatureCheck: true, disableLoadToken: true, urlConfigs: DEV_API_URLS,
  });
  const poolId = pool.toBase58();
  const { poolInfo, poolKeys, computePoolInfo, tickData } = await raydium.clmm.getPoolInfoFromRpc(poolId);
  assert.equal(poolKeys.programId, clmmProgram.toBase58());
  assert.deepEqual(
    [poolInfo.mintA.address, poolInfo.mintB.address].sort(),
    [saved.assetMint, savedPool.tokenB].sort(),
  );
  assert.equal(poolInfo.mintA.decimals, 2);
  assert.equal(poolInfo.mintB.decimals, 2);
  const assetIsMintA = poolInfo.mintA.address === saved.assetMint;
  const priceOfAsset = (price) => (
    assetIsMintA ? new Decimal(price) : new Decimal(1).div(price)
  ).toFixed(12);
  const priceBefore = priceOfAsset(computePoolInfo.currentPrice.toString());
  const quote = PoolUtils.computeAmountOut({
    poolInfo: computePoolInfo, tickArrayCache: tickData[poolId], baseMint: assetMint,
    epochInfo: await rpc.getEpochInfo(), amountIn, slippage: 0.01, catchLiquidityInsufficient: false,
  });
  const expectedOut = quote.amountOut.amount;
  assert.ok(quote.allTrade && !expectedOut.isZero());
  // Round up so the tolerance never exceeds one percent at two decimals.
  const minimum = expectedOut.muln(99).addn(99).divn(100);
  const tooHigh = new BN("18446744073709551615");
  const bitmap = new PublicKey(poolKeys.exBitmapAccount);
  const ticks = quote.remainingAccounts.filter((key) => !key.equals(bitmap));
  const setup = await program.methods.configurePair().accountsStrict({
    admin, vault, quoteMint, pool, pair, quoteReserve,
    tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
  }).instruction();
  const swap = (minimumOut) => program.methods.swap(amountIn, minimumOut, true).accountsStrict({
    admin, vault, pair, positionRecord, assetMint, quoteMint, reserve, quoteReserve, pool,
    ammConfig: new PublicKey(poolInfo.config.id),
    observation: new PublicKey(poolKeys.observationId),
    poolInput: new PublicKey(assetIsMintA ? poolKeys.vault.A : poolKeys.vault.B),
    poolOutput: new PublicKey(assetIsMintA ? poolKeys.vault.B : poolKeys.vault.A),
    tokenProgram: TOKEN_PROGRAM_ID, token2022Program: TOKEN_2022_PROGRAM_ID,
    memoProgram, clmmProgram,
  }).remainingAccounts([bitmap, ...ticks].map((pubkey) => ({
    pubkey, isSigner: false, isWritable: true,
  }))).instruction();

  async function transaction(minimumOut) {
    const recent = await rpc.getLatestBlockhash("confirmed");
    const message = new TransactionMessage({
      payerKey: admin, recentBlockhash: recent.blockhash,
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 500000 }), setup, await swap(minimumOut)],
    }).compileToV0Message();
    return { recent, tx: new VersionedTransaction(message) };
  }
  const simulate = async (minimumOut) => {
    const { tx } = await transaction(minimumOut);
    return (await rpc.simulateTransaction(tx, {
      commitment: "confirmed", replaceRecentBlockhash: true, sigVerify: false,
    })).value;
  };

  const rejected = await simulate(tooHigh);
  assert.ok(rejected.err && rejected.logs?.some((line) => line.includes("TooLittleOutputReceived")),
    JSON.stringify(rejected.logs?.slice(-14) ?? rejected.err));
  console.log("Slippage сынағы — TooLittleOutputReceived");
  const accepted = await simulate(minimum);
  assert.equal(accepted.err, null, JSON.stringify(accepted.logs?.slice(-14)));
  console.log("Swap алдындағы баға (TOKEN_B / TOKEN_A) —", priceBefore);
  console.log("Күтілетін TOKEN_B (raw) —", expectedOut.toString());
  console.log("Минимум TOKEN_B (raw) —", minimum.toString());
  console.log("WEEK 12 SWAP SIM PASS");
  if (!send) return;

  const { recent, tx } = await transaction(minimum);
  const signed = await provider.wallet.signTransaction(tx);
  const signature = await rpc.sendRawTransaction(signed.serialize(), {
    skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3,
  });
  console.log("Swap tx —", explorer(signature));
  await confirm(rpc, signature, recent.lastValidBlockHeight);
  const [afterA, afterB, afterPool] = await Promise.all([
    getAccount(rpc, reserve), getAccount(rpc, quoteReserve), raydium.clmm.getRpcClmmPoolInfo({ poolId }),
  ]);
  assert.equal(balanceBefore - afterA.amount, BigInt(amountIn.toString()));
  assert.ok(afterB.owner.equals(vault) && afterB.mint.equals(quoteMint));
  assert.ok(afterB.amount >= BigInt(minimum.toString()));
  const priceAfter = priceOfAsset(afterPool.currentPrice.toString());
  console.log("Swap кейінгі баға (TOKEN_B / TOKEN_A) —", priceAfter);
  console.log("Vault TOKEN_A (raw) —", afterA.amount.toString());
  console.log("Vault TOKEN_B (raw) —", afterB.amount.toString());
  fs.writeFileSync(".anchor/week12-own-swap.json", JSON.stringify({
    signature, vault: saved.vault, pool: poolId,
    amountIn: amountIn.toString(), minAmountOut: minimum.toString(),
    actualAmountOut: afterB.amount.toString(), priceBefore, priceAfter,
    rejected: "TooLittleOutputReceived (simulation)",
  }, null, 2) + "\n");
  console.log("WEEK 12 DEVNET SWAP PASS");
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
