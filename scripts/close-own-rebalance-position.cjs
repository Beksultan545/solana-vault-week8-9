const assert = require("node:assert/strict");
const fs = require("node:fs");
const { AnchorProvider, BN, Program } = require("@coral-xyz/anchor");
const {
  ComputeBudgetProgram, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction,
} = require("@solana/web3.js");
const {
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID,
  getAccount, unpackAccount,
} = require("@solana/spl-token");
const {
  Raydium, DEV_API_URLS, DEVNET_PROGRAM_ID, PositionInfoLayout,
  TickUtils, getPdaTickArrayAddress,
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
  const opened = read(".anchor/week13-rebalance-old.json");
  const evidence = ".anchor/week13-rebalance-close.json";
  if (send && fs.existsSync(evidence)) {
    console.log("Позиция бұрын жабылған —", explorer(read(evidence).signature));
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


  const { poolInfo, poolKeys, computePoolInfo } = await raydium.clmm.getPoolInfoFromRpc(poolId);
  assert.ok(computePoolInfo.tickCurrent >= upperTick,
    "Ескі позиция енді диапазоннан тыс емес");
  const spacing = poolInfo.config.tickSpacing;
  const tickArray = (boundary) => getPdaTickArrayAddress(
    clmmProgram, pool, TickUtils.getTickArrayStartIndexByTick(boundary, spacing),
  ).publicKey;
  const accounts = {
    admin, vault, pair, positionRecord, assetMint, quoteMint, reserve, quoteReserve, pool,
    poolFirst: key(poolKeys.vault.A), poolSecond: key(poolKeys.vault.B),
    nftMint, nftAccount, personalPosition,
    protocolPosition: getPdaProtocolPositionAddress(clmmProgram, pool, lowerTick, upperTick).publicKey,
    lowerTickArray: tickArray(lowerTick), upperTickArray: tickArray(upperTick),
    bitmap: key(poolKeys.exBitmapAccount),
    systemProgram: SystemProgram.programId, tokenProgram: TOKEN_PROGRAM_ID,
    token2022Program: TOKEN_2022_PROGRAM_ID, clmmProgram,
    memoProgram: key("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
  };
  const close = (minA, minB) => program.methods.closePosition(
    new BN(minA.toString()), new BN(minB.toString()),
  ).accountsStrict(accounts).instruction();

  const before = await balances();
  const preview = await simulate([await close(0n, 0n)]);
  const expected = preview.map((amount, i) => amount - before[i]);
  assert.ok(expected.every((amount) => amount >= 0n) && expected.some((amount) => amount > 0n));

  // Round up because both test tokens have only two decimals.
  const minimum = expected.map((amount) => (99n * amount + 99n) / 100n);
  const instruction = await close(...minimum);
  const checked = await simulate([instruction]);
  assert.ok(checked.every((amount, i) => amount - before[i] >= minimum[i]));
  console.log("Ағымдағы тик —", computePoolInfo.tickCurrent);
  console.log("Күтілетін TOKEN_A (raw) —", expected[0].toString(), "| минимум —", minimum[0].toString());
  console.log("Күтілетін TOKEN_B (raw) —", expected[1].toString(), "| минимум —", minimum[1].toString());
  console.log("WEEK 13 CLOSE SIM PASS");
  if (!send) return;

  const signature = await confirm([instruction]);
  const [after, closed] = await Promise.all([
    balances(),
    rpc.getMultipleAccountsInfo([positionRecord, personalPosition, nftAccount], "confirmed"),
  ]);
  assert.ok(closed.every((account) => account === null), "Позиция аккаунттары жабылмады");
  const returned = after.map((amount, i) => amount - before[i]);
  assert.ok(returned.every((amount, i) => amount >= minimum[i]));
  const asset = returned[0].toString();
  const quote = returned[1].toString();
  console.log("Vault-қа қайтқан TOKEN_A (raw) —", asset);
  console.log("Vault-қа қайтқан TOKEN_B (raw) —", quote);
  console.log("Позиция және NFT токен аккаунты жабылды.");
  fs.writeFileSync(evidence, JSON.stringify({
    signature, personalPosition, asset, quote, lowerTick, upperTick,
  }, null, 2) + "\n");
  console.log("WEEK 13 OLD POSITION CLOSE PASS");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
