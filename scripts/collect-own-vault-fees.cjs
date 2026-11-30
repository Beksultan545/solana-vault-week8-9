const assert = require("node:assert/strict");
const fs = require("node:fs");
const { AnchorProvider, BN, Program } = require("@coral-xyz/anchor");
const {
  ComputeBudgetProgram, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction,
} = require("@solana/web3.js");
const {
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync,
  getAccount, unpackAccount,
} = require("@solana/spl-token");
const {
  Raydium, DEV_API_URLS, DEVNET_PROGRAM_ID, ClmmInstrument, PoolUtils,
  PositionInfoLayout, SqrtPriceMath, TickUtils, getPdaTickArrayAddress,
  getPdaProtocolPositionAddress,
} = require("@raydium-io/raydium-sdk-v2");

const read = (path) => JSON.parse(fs.readFileSync(path, "utf8"));
const key = (value) => new PublicKey(value);
const explorer = (signature) => `https://explorer.solana.com/tx/${signature}?cluster=devnet`;

async function main() {
  const send = process.argv.length === 3 && process.argv[2] === "--send";
  assert.ok(send || process.argv.length === 2, "Параметр — --send");
  const saved = read(".anchor/week8-own-devnet.json");
  const savedPool = read(".anchor/week11-own-pool.json");
  const opened = read(".anchor/week13-own-position.json");
  const evidence = ".anchor/week13-own-fees.json";
  if (send && fs.existsSync(evidence)) {
    console.log("Комиссия бұрын жиналған —", explorer(read(evidence).signature));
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
  const pair = derive("pair", vault);
  const reserve = key(saved.reserve);
  const quoteReserve = derive("quote_reserve", vault);
  const positionRecord = derive("position", pair);
  const active = await program.account.positionRecord.fetch(positionRecord);
  assert.equal(active.personalPosition.toBase58(), opened.personalPosition);
  const { personalPosition, nftMint, nftAccount, lowerTick, upperTick } = active;

  async function readPosition() {
    const account = await rpc.getAccountInfo(personalPosition);
    assert.ok(account?.owner.equals(clmmProgram), "Raydium позициясы табылмады");
    return PositionInfoLayout.decode(account.data);
  }
  const liquidity = (await readPosition()).liquidity;
  assert.ok(!liquidity.isZero());

  const raydium = await Raydium.load({
    connection: rpc, cluster: "devnet", disableFeatureCheck: true,
    disableLoadToken: true, urlConfigs: DEV_API_URLS,
  });
  const traderA = getAssociatedTokenAddressSync(assetMint, admin);
  const traderB = getAssociatedTokenAddressSync(quoteMint, admin);
  const reserves = [reserve, quoteReserve];
  const balances = () => Promise.all(reserves.map(async (address) => (await getAccount(rpc, address)).amount));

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

  async function simulate(instructions) {
    const { tx } = await transaction(instructions);
    const { value } = await rpc.simulateTransaction(tx, {
      commitment: "confirmed", sigVerify: false, replaceRecentBlockhash: true,
      accounts: { encoding: "base64", addresses: reserves.map((address) => address.toBase58()) },
    });
    assert.equal(value.err, null, JSON.stringify(value.logs?.slice(-20)));
    return value.accounts.map((account, i) => {
      assert.ok(account, "Симуляция Vault балансын қайтармады");
      return unpackAccount(reserves[i], {
        ...account, owner: key(account.owner), data: Buffer.from(account.data[0], "base64"),
      }).amount;
    });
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

  const batches = [];
  for (let batch = 0; batch < (send ? 40 : 1); batch += 1) {
    const { poolInfo, poolKeys, computePoolInfo, tickData } = await raydium.clmm.getPoolInfoFromRpc(poolId);
    const tick = computePoolInfo.tickCurrent;
    assert.ok(lowerTick < tick && tick < upperTick, "Пул бағасы позиция диапазонынан шығып кеткен");
    const spacing = poolInfo.config.tickSpacing;
    const bitmap = key(poolKeys.exBitmapAccount);
    const tickArray = (boundary) => getPdaTickArrayAddress(
      clmmProgram, pool, TickUtils.getTickArrayStartIndexByTick(boundary, spacing),
    ).publicKey;
    const collect = await program.methods.collectFees().accountsStrict({
      admin, vault, pair, positionRecord, assetMint, quoteMint, reserve, quoteReserve, pool,
      poolFirst: key(poolKeys.vault.A), poolSecond: key(poolKeys.vault.B),
      nftMint, nftAccount, personalPosition,
      protocolPosition: getPdaProtocolPositionAddress(clmmProgram, pool, lowerTick, upperTick).publicKey,
      lowerTickArray: tickArray(lowerTick), upperTickArray: tickArray(upperTick), bitmap,
      systemProgram: SystemProgram.programId, tokenProgram: TOKEN_PROGRAM_ID,
      token2022Program: TOKEN_2022_PROGRAM_ID, clmmProgram,
      memoProgram: key("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
    }).instruction();

    const before = await balances();
    const positive = (after) => after.some((amount, i) => amount > before[i]);
    let instructions = [collect];
    let afterSim = await simulate(instructions);

    if (!positive(afterSim)) {
      const epochInfo = await rpc.getEpochInfo();
      function swap(inputMint, outputMint, inputAccount, outputAccount, amount) {
        const quote = PoolUtils.computeAmountOut({
          poolInfo: computePoolInfo, tickArrayCache: tickData[poolId], baseMint: inputMint,
          epochInfo, amountIn: amount, slippage: 0.03, catchLiquidityInsufficient: false,
        });
        assert.ok(quote.allTrade && !quote.minAmountOut.amount.isZero());
        const inputFirst = poolInfo.mintA.address === inputMint.toBase58();
        const limit = SqrtPriceMath.getSqrtPriceX64FromTick(inputFirst ? lowerTick + 1 : upperTick - 1);
        const ticks = quote.remainingAccounts.filter((address) => !address.equals(bitmap));
        return {
          minimum: quote.minAmountOut.amount,
          ix: ClmmInstrument.swapInstruction(
            clmmProgram, admin, pool, key(poolInfo.config.id), inputAccount, outputAccount,
            key(inputFirst ? poolKeys.vault.A : poolKeys.vault.B),
            key(inputFirst ? poolKeys.vault.B : poolKeys.vault.A),
            inputMint, outputMint, ticks, key(poolKeys.observationId),
            amount, quote.minAmountOut.amount, limit, true, bitmap,
          ),
        };
      }
      const forward = swap(assetMint, quoteMint, traderA, traderB, new BN(250));
      const reverse = swap(quoteMint, assetMint, traderB, traderA, forward.minimum);
      const swaps = [forward.ix, reverse.ix];
      instructions = [...swaps, collect];
      afterSim = await simulate(instructions);
      if (send && !positive(afterSim)) {
        const signature = await confirm(swaps);
        batches.push(signature);
        console.log("Сынақ айырбас тобы —", batch + 1);
        continue;
      }
    }

    console.log("Симуляциядағы комиссия TOKEN_A (raw) —", (afterSim[0] - before[0]).toString());
    console.log("Симуляциядағы комиссия TOKEN_B (raw) —", (afterSim[1] - before[1]).toString());
    console.log("WEEK 13 FEE SIM PASS");
    if (!send) return;

    const signature = await confirm(instructions);
    const after = await balances();
    assert.ok(positive(after), "Vault-қа комиссия түскені расталмады");
    assert.ok((await readPosition()).liquidity.eq(liquidity), "Позиция өтімділігі өзгерген");
    const feeA = (after[0] - before[0]).toString();
    const feeB = (after[1] - before[1]).toString();
    console.log("Жиналған комиссия TOKEN_A (raw) —", feeA);
    console.log("Жиналған комиссия TOKEN_B (raw) —", feeB);
    console.log("Позиция өтімділігі —", liquidity.toString());
    fs.writeFileSync(evidence, JSON.stringify({ signature, batches, feeA, feeB }, null, 2) + "\n");
    console.log("WEEK 13 DEVNET FEES PASS");
    return;
  }

  throw new Error("40 топтан кейін алынатын комиссия 1 raw бірлікке жетпеді.");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
