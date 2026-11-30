const assert = require("node:assert/strict");
const fs = require("node:fs");
const { BN } = require("@coral-xyz/anchor");
const { Connection, PublicKey } = require("@solana/web3.js");
const { Raydium, DEV_API_URLS, DEVNET_PROGRAM_ID, PoolInfoLayout, PoolUtils } =
  require("@raydium-io/raydium-sdk-v2");

async function main() {
  const saved = JSON.parse(fs.readFileSync(".anchor/week11-own-pool.json", "utf8"));
  const rpc = new Connection("https://api.devnet.solana.com", "confirmed");
  assert.equal(await rpc.getGenesisHash(), "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");

  const account = await rpc.getAccountInfo(new PublicKey(saved.pool));
  assert.ok(account?.owner.equals(DEVNET_PROGRAM_ID.CLMM_PROGRAM_ID), "Devnet пулы табылмады");
  const raydium = await Raydium.load({
    connection: rpc, owner: PoolInfoLayout.decode(account.data).creator,
    cluster: "devnet", urlConfigs: DEV_API_URLS,
    disableFeatureCheck: true, disableLoadToken: true,
  });

  const { poolInfo, computePoolInfo, tickData } =
    await raydium.clmm.getPoolInfoFromRpc(saved.pool);
  const [input, output] = poolInfo.mintA.address === saved.tokenA
    ? [poolInfo.mintA, poolInfo.mintB] : [poolInfo.mintB, poolInfo.mintA];
  assert.equal(input.address, saved.tokenA);
  assert.equal(output.address, saved.tokenB);

  const amountIn = new BN(10).pow(new BN(input.decimals));
  const quote = PoolUtils.computeAmountOutFormat({
    poolInfo: computePoolInfo, tickArrayCache: tickData[saved.pool],
    amountIn, tokenOut: output, slippage: 0.01,
    epochInfo: await raydium.fetchEpochInfo(),
  });

  const expected = quote.amountOut.amount.raw;
  const minimum = expected.muln(99).addn(99).divn(100);
  assert.ok(quote.allTrade && !minimum.isZero(), "Өтімділік жеткіліксіз");

  console.log("Кіріс, TOKEN_A (raw) —", amountIn.toString());
  console.log("Күтілетін TOKEN_B (raw) —", expected.toString());
  console.log("Ең аз қабылданатын TOKEN_B (raw) —", minimum.toString());
  console.log("WEEK 12 QUOTE PASS");
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
