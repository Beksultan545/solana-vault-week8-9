import { BN } from "@coral-xyz/anchor";
import {
  DEVNET_PROGRAM_ID,
  DEV_API_URLS,
  LiquidityMath,
  MAX_TICK,
  MEMO_PROGRAM_ID,
  MIN_TICK,
  PoolInfoLayout,
  PoolUtils,
  PositionInfoLayout,
  Raydium,
  SqrtPriceMath,
  TickUtils,
  getPdaExBitmapAccount,
  getPdaPersonalPositionAddress,
  getPdaTickArrayAddress,
} from "@raydium-io/raydium-sdk-v2";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAccount,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, SYSVAR_RENT_PUBKEY, SystemProgram } from "@solana/web3.js";
import { IS_DEMO, POOL_ID, TOKEN_MINT, VAULT_CONFIGURED } from "../config";
import { parseAmount } from "./amount";
import { connection, getProgram, requireDevnet, vaultPda } from "./vault";
import type { BrowserWallet } from "./wallet";

const clmmProgram = DEVNET_PROGRAM_ID.CLMM_PROGRAM_ID;
const bitmap = getPdaExBitmapAccount(clmmProgram, POOL_ID).publicKey;
const tokenProgram = TOKEN_PROGRAM_ID;
const tokenProgram2022 = TOKEN_2022_PROGRAM_ID;
const systemProgram = SystemProgram.programId;
const limit = [ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 })];
const writable = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });

async function readMarket(wallet?: BrowserWallet) {
  if (IS_DEMO || !VAULT_CONFIGURED) throw new Error("Откройте Raydium vault.");
  await requireDevnet();
  const [state, poolAccount] = await Promise.all([
    getProgram().account.vaultState.fetch(vaultPda),
    connection.getAccountInfo(POOL_ID),
  ]);
  if (wallet && !state.admin.equals(wallet.publicKey)) {
    throw new Error("Подключите devnet-кошелёк администратора этого vault.");
  }
  if (!poolAccount?.owner.equals(clmmProgram)) throw new Error("Пул Raydium CLMM не найден на devnet.");
  const pool = PoolInfoLayout.decode(poolAccount.data);
  const aIsMint0 = pool.mintA.equals(TOKEN_MINT);
  const [mintA, mintB] = aIsMint0 ? [pool.mintA, pool.mintB] : [pool.mintB, pool.mintA];
  if (!mintA.equals(state.tokenMint) || !mintB.equals(state.tokenMintB)) {
    throw new Error("Пара токенов пула и vault не совпадает.");
  }
  const [tokenA, tokenB] = await Promise.all([
    getAccount(connection, state.vaultTokenAccount),
    getAccount(connection, state.vaultTokenAccountB),
  ]);
  return {
    state, pool, aIsMint0,
    balanceA: tokenA.amount,
    balanceB: tokenB.amount,
    decimalsA: aIsMint0 ? pool.mintDecimalsA : pool.mintDecimalsB,
    decimalsB: aIsMint0 ? pool.mintDecimalsB : pool.mintDecimalsA,
  };
}

type Market = Awaited<ReturnType<typeof readMarket>>;
const hasPosition = ({ state }: Market) => !state.positionNftMint.equals(PublicKey.default);

export async function loadMarketView() {
  const market = await readMarket();
  return {
    balanceA: market.balanceA,
    balanceB: market.balanceB,
    decimalsA: market.decimalsA,
    decimalsB: market.decimalsB,
    tick: market.pool.tickCurrent,
    tickSpacing: market.pool.tickSpacing,
    nft: hasPosition(market) ? market.state.positionNftMint.toBase58() : null,
  };
}

function vaultAccounts(market: Market, wallet: BrowserWallet) {
  return {
    admin: wallet.publicKey,
    vaultState: vaultPda,
    vaultTokenAccount: market.state.vaultTokenAccount,
    vaultTokenAccountB: market.state.vaultTokenAccountB,
  };
}

function positionAccounts(market: Market, wallet: BrowserWallet, nft: PublicKey, lower: number, upper: number) {
  const { pool } = market;
  const lowerStart = TickUtils.getTickArrayStartIndexByTick(lower, pool.tickSpacing);
  const upperStart = TickUtils.getTickArrayStartIndexByTick(upper, pool.tickSpacing);
  return {
    lowerStart,
    upperStart,
    remaining: PoolUtils.isOverflowDefaultTickarrayBitmap(pool.tickSpacing, [lowerStart, upperStart])
      ? [writable(bitmap)]
      : [],
    accounts: {
      ...vaultAccounts(market, wallet),
      poolState: POOL_ID,
      positionNftMint: nft,
      positionNftAccount: getAssociatedTokenAddressSync(nft, vaultPda, true, tokenProgram2022),
      personalPosition: getPdaPersonalPositionAddress(clmmProgram, nft).publicKey,
      tickArrayLower: getPdaTickArrayAddress(clmmProgram, POOL_ID, lowerStart).publicKey,
      tickArrayUpper: getPdaTickArrayAddress(clmmProgram, POOL_ID, upperStart).publicKey,
      tokenVault0: pool.vaultA,
      tokenVault1: pool.vaultB,
      vault0Mint: pool.mintA,
      vault1Mint: pool.mintB,
      clmmProgram,
      tokenProgram,
      tokenProgram2022,
      systemProgram,
    },
  };
}

export async function swapVault(wallet: BrowserWallet, text: string, aToB: boolean) {
  const market = await readMarket(wallet);
  const { pool, aIsMint0 } = market;
  const amount = parseAmount(text, aToB ? market.decimalsA : market.decimalsB);
  if (amount <= 0n || amount > (aToB ? market.balanceA : market.balanceB)) {
    throw new Error("Введите сумму обмена в пределах баланса vault.");
  }
  const mint0IsInput = aIsMint0 === aToB;
  const raydium = await Raydium.load({
    connection,
    owner: wallet.publicKey,
    cluster: "devnet",
    urlConfigs: DEV_API_URLS,
    disableFeatureCheck: true,
    disableLoadToken: true,
  });
  const { poolInfo, computePoolInfo, tickData } = await raydium.clmm.getPoolInfoFromRpc(POOL_ID.toBase58());
  const amountIn = new BN(amount.toString());
  const quote = PoolUtils.computeAmountOutFormat({
    poolInfo: computePoolInfo,
    tickArrayCache: tickData[POOL_ID.toBase58()],
    amountIn,
    tokenOut: mint0IsInput ? poolInfo.mintB : poolInfo.mintA,
    slippage: 0.01,
    epochInfo: await raydium.fetchEpochInfo(),
  });
  const minimum = quote.amountOut.amount.raw.muln(99).divn(100);
  if (!quote.allTrade || minimum.isZero()) throw new Error("Пулу не хватает ликвидности для этой суммы.");
  const remaining = [bitmap, ...quote.remainingAccounts.filter((key) => !key.equals(bitmap))];
  return getProgram(wallet).methods.swap(amountIn, minimum, aToB)
    .accountsStrict({
      ...vaultAccounts(market, wallet),
      ammConfig: pool.ammConfig,
      poolState: POOL_ID,
      inputVault: mint0IsInput ? pool.vaultA : pool.vaultB,
      outputVault: mint0IsInput ? pool.vaultB : pool.vaultA,
      observationState: pool.observationId,
      inputVaultMint: mint0IsInput ? pool.mintA : pool.mintB,
      outputVaultMint: mint0IsInput ? pool.mintB : pool.mintA,
      clmmProgram, tokenProgram, tokenProgram2022, memoProgram: MEMO_PROGRAM_ID,
    })
    .remainingAccounts(remaining.map(writable)).preInstructions(limit).rpc();
}

export async function openVaultPosition(
  wallet: BrowserWallet,
  tickLower: number,
  tickUpper: number,
  maxAInput: string,
  maxBInput: string,
  baseIsA: boolean,
) {
  const market = await readMarket(wallet);
  if (hasPosition(market)) throw new Error("Сначала закройте текущую позицию vault.");
  const { tickSpacing, tickCurrent } = market.pool;
  if (!Number.isSafeInteger(tickLower) || !Number.isSafeInteger(tickUpper) ||
      tickLower < MIN_TICK || tickUpper > MAX_TICK ||
      tickLower % tickSpacing !== 0 || tickUpper % tickSpacing !== 0 ||
      !(tickLower < tickCurrent && tickCurrent < tickUpper)) {
    throw new Error(`Текущий тик ${tickCurrent} должен быть внутри диапазона, а границы кратны ${tickSpacing}.`);
  }
  const maxA = parseAmount(maxAInput, market.decimalsA);
  const maxB = parseAmount(maxBInput, market.decimalsB);
  if (maxA <= 0n || maxB <= 0n || maxA > market.balanceA || maxB > market.balanceB) {
    throw new Error("Лимиты TOKEN_A и TOKEN_B должны быть больше нуля и в пределах балансов vault.");
  }
  const nft = Keypair.generate();
  const { accounts, remaining, lowerStart, upperStart } =
    positionAccounts(market, wallet, nft.publicKey, tickLower, tickUpper);
  const [max0, max1] = market.aIsMint0 ? [maxA, maxB] : [maxB, maxA];
  return getProgram(wallet).methods.openPosition(
    tickLower, tickUpper, lowerStart, upperStart,
    new BN(max0.toString()), new BN(max1.toString()), baseIsA === market.aIsMint0,
  )
    .accountsStrict({ ...accounts, rent: SYSVAR_RENT_PUBKEY, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID })
    .remainingAccounts(remaining).preInstructions(limit).signers([nft]).rpc();
}

async function readPosition(wallet: BrowserWallet) {
  const market = await readMarket(wallet);
  if (!hasPosition(market)) throw new Error("У vault нет открытой позиции.");
  const nft = market.state.positionNftMint;
  const [position, owner] = await Promise.all([
    connection.getAccountInfo(getPdaPersonalPositionAddress(clmmProgram, nft).publicKey),
    getAccount(connection, getAssociatedTokenAddressSync(nft, vaultPda, true, tokenProgram2022), "confirmed", tokenProgram2022),
  ]);
  if (!position?.owner.equals(clmmProgram) || !owner.owner.equals(vaultPda) ||
      !owner.mint.equals(nft) || owner.amount !== 1n) {
    throw new Error("Не удалось подтвердить NFT позиции vault.");
  }
  const data = PositionInfoLayout.decode(position.data);
  if (!data.poolId.equals(POOL_ID) || !data.nftMint.equals(nft)) {
    throw new Error("Открытая позиция принадлежит другому пулу.");
  }
  const { accounts, remaining } = positionAccounts(market, wallet, nft, data.tickLower, data.tickUpper);
  return { market, data, accounts: { ...accounts, memoProgram: MEMO_PROGRAM_ID }, remaining };
}

export async function collectVaultFees(wallet: BrowserWallet) {
  const { accounts, remaining } = await readPosition(wallet);
  return getProgram(wallet).methods.collectFees()
    .accountsStrict(accounts).remainingAccounts(remaining).preInstructions(limit).rpc();
}

export async function closeVaultPosition(wallet: BrowserWallet) {
  const { market, data, accounts, remaining } = await readPosition(wallet);
  const { amountA, amountB } = LiquidityMath.getAmountsFromLiquidity(
    market.pool.sqrtPriceX64,
    SqrtPriceMath.getSqrtPriceX64FromTick(data.tickLower),
    SqrtPriceMath.getSqrtPriceX64FromTick(data.tickUpper),
    data.liquidity,
    false,
  );
  return getProgram(wallet).methods.closePosition(amountA.muln(99).divn(100), amountB.muln(99).divn(100))
    .accountsStrict(accounts).remainingAccounts(remaining).preInstructions(limit).rpc();
}

export async function syncVault(wallet: BrowserWallet) {
  const market = await readMarket(wallet);
  if (hasPosition(market) || market.balanceB !== 0n) {
    throw new Error("Закройте позицию и обменяйте весь TOKEN_B на TOKEN_A.");
  }
  return getProgram(wallet).methods.syncVault().accountsStrict(vaultAccounts(market, wallet)).rpc();
}
