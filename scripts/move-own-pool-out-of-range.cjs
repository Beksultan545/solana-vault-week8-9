const assert = require("node:assert/strict");
const fs = require("node:fs");
const { AnchorProvider, BN, Program } = require("@coral-xyz/anchor");
const {
  ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction,
} = require("@solana/web3.js");
const {
  getAssociatedTokenAddressSync,
  getAccount,
} = require("@solana/spl-token");
const {
  Raydium, DEV_API_URLS, DEVNET_PROGRAM_ID, ClmmInstrument, PoolUtils,
  PoolInfoLayout,
} = require("@raydium-io/raydium-sdk-v2");

const read = (path) => JSON.parse(fs.readFileSync(path, "utf8"));
const key = (value) => new PublicKey(value);
const explorer = (signature) => `https://explorer.solana.com/tx/${signature}?cluster=devnet`;

async function main() {
  const send = process.argv.length === 3 && process.argv[2] === "--send";
  assert.ok(send || process.argv.length === 2, "Параметр — --send");
  const saved = read(".anchor/week8-own-devnet.json");
  const savedPool = read(".anchor/week11-own-pool.json");
  const opened = read(".anchor/week13-rebalance-old.json");
  const evidence = ".anchor/week13-rebalance-swap.json";
  if (send && fs.existsSync(evidence)) {
    console.log("Диапазоннан шығарған swap бұрын орындалған —", explorer(read(evidence).signature));
    return;
  }

  const provider = AnchorProvider.local("https://api.devnet.solana.com", {
    commitment: "confirmed", preflightCommitment: "confirmed",
  });
  const rpc = provider.connection;
  assert.equal(await rpc.getGenesisHash(), "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
  const admin = provider.wallet.publicKey;
  assert.equal(admin.toBase58(), saved.admin);
  const idl = read("target/idl/simple_vault.json");
  assert.equal(idl.address, saved.programId);
  const program = new Program(idl, provider);

  const clmmProgram = DEVNET_PROGRAM_ID.CLMM_PROGRAM_ID;
  const vault = key(saved.vault);
  const pool = key(savedPool.pool);
  const poolId = pool.toBase58();
  const assetMint = key(saved.assetMint);
  const quoteMint = key(savedPool.tokenB);
  const derive = (seed, address) => PublicKey.findProgramAddressSync(
    [Buffer.from(seed), address.toBuffer()], program.programId,
  )[0];
  const positionRecord = derive("position", derive("pair", vault));
  const active = await program.account.positionRecord.fetch(positionRecord);
  assert.equal(active.personalPosition.toBase58(), opened.personalPosition);
  const { lowerTick, upperTick } = active;

  const raydium = await Raydium.load({
    connection: rpc, cluster: "devnet", disableFeatureCheck: true,
    disableLoadToken: true, urlConfigs: DEV_API_URLS,
  });
  async function transaction(instructions) {
    const recent = await rpc.getLatestBlockhash("confirmed");
    const message = new TransactionMessage({
      payerKey: admin, recentBlockhash: recent.blockhash,
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 950000 }), ...instructions],
    }).compileToV0Message();
    const tx = new VersionedTransaction(message);
    assert.ok(tx.serialize().length <= 1232, "Транзакция көлемі пакет шегінен асты");
    return { recent, tx };
  }

  async function confirm(instructions) {
    const { recent, tx } = await transaction(instructions);
    const signed = await provider.wallet.signTransaction(tx);
    const signature = await rpc.sendRawTransaction(signed.serialize(), {
      preflightCommitment: "confirmed", skipPreflight: false, maxRetries: 3,
    });
    console.log("Devnet tx —", explorer(signature));
    for (let attempt = 0; attempt < 90; attempt += 1) {
      const { value: [status] } = await rpc.getSignatureStatuses([signature], { searchTransactionHistory: true });
      if (status?.err) throw new Error(JSON.stringify(status.err));
      if (["confirmed", "finalized"].includes(status?.confirmationStatus)) return signature;
      if (await rpc.getBlockHeight("confirmed") > recent.lastValidBlockHeight) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error("Транзакция күйін Explorer-ден тексер — " + explorer(signature));
  }


  const { poolInfo, poolKeys, computePoolInfo, tickData } = await raydium.clmm.getPoolInfoFromRpc(poolId);
  const before = computePoolInfo.tickCurrent;
  assert.ok(lowerTick <= before && before < upperTick, "Бастапқы тик позиция диапазонында болуы керек");
  assert.deepEqual(
    [poolInfo.mintA.address, poolInfo.mintB.address].sort(),
    [assetMint.toBase58(), quoteMint.toBase58()].sort(),
  );

  // Raydium's MintB → MintA direction increases the pool tick.
  const inputMint = key(poolInfo.mintB.address);
  const outputMint = key(poolInfo.mintA.address);
  const inputAccount = getAssociatedTokenAddressSync(inputMint, admin);
  const outputAccount = getAssociatedTokenAddressSync(outputMint, admin);
  const balance = (await getAccount(rpc, inputAccount)).amount;
  const epochInfo = await rpc.getEpochInfo();
  const bitmap = key(poolKeys.exBitmapAccount);
  let selected;

  for (const raw of [250, 500, 750, 1000, 1250, 1500]) {
    if (BigInt(raw) > balance) break;
    const amount = new BN(raw);
    const quote = PoolUtils.computeAmountOut({
      poolInfo: computePoolInfo, tickArrayCache: tickData[poolId], baseMint: inputMint,
      epochInfo, amountIn: amount, slippage: 0.01, catchLiquidityInsufficient: true,
    });
    if (!quote.allTrade || quote.minAmountOut.amount.isZero()) continue;

    const instruction = ClmmInstrument.swapInstruction(
      clmmProgram, admin, pool, key(poolInfo.config.id), inputAccount, outputAccount,
      key(poolKeys.vault.B), key(poolKeys.vault.A), inputMint, outputMint,
      quote.remainingAccounts.filter((address) => !address.equals(bitmap)),
      key(poolKeys.observationId), amount, quote.minAmountOut.amount, new BN(0), true, bitmap,
    );
    const { tx } = await transaction([instruction]);
    const { value } = await rpc.simulateTransaction(tx, {
      commitment: "confirmed", sigVerify: false, replaceRecentBlockhash: true,
      accounts: { encoding: "base64", addresses: [poolId] },
    });
    assert.equal(value.err, null, JSON.stringify(value.logs?.slice(-20)));
    const account = value.accounts?.[0];
    assert.equal(account?.owner, clmmProgram.toBase58());
    const after = PoolInfoLayout.decode(Buffer.from(account.data[0], "base64")).tickCurrent;
    if (after > upperTick) {
      selected = { instruction, raw, after };
      break;
    }
  }

  assert.ok(selected, "15 сынақ токеніне дейінгі көлеммен диапазоннан шығу расталмады");
  console.log("Бастапқы тик —", before, "| жоғарғы шек —", upperTick);
  console.log("Swap кірісі (raw) —", selected.raw, "| mint —", inputMint.toBase58());
  console.log("Симуляциядағы соңғы тик —", selected.after);
  console.log("WEEK 13 OUT OF RANGE SIM PASS");
  if (!send) return;

  const signature = await confirm([selected.instruction]);
  const account = await rpc.getAccountInfo(pool, "confirmed");
  assert.ok(account?.owner.equals(clmmProgram));
  const after = PoolInfoLayout.decode(account.data).tickCurrent;
  assert.ok(after > upperTick, "Devnet-тегі тик жоғарғы шектен асқан жоқ");
  assert.ok((await program.account.positionRecord.fetch(positionRecord))
    .personalPosition.equals(active.personalPosition));
  fs.writeFileSync(evidence, JSON.stringify({
    signature, before, after, lowerTick, upperTick, amountIn: selected.raw,
  }, null, 2) + "\n");
  console.log("Devnet-тегі соңғы тик —", after);
  console.log("WEEK 13 DEVNET OUT OF RANGE PASS");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
