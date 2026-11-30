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
  if (IS_DEMO || !VAULT_CONFIGURED) throw new Error("Raydium қоймасын аш.");
  await requireDevnet();
  const [state, poolAccount] = await Promise.all([
    getProgram().account.vaultState.fetch(vaultPda),
    connection.getAccountInfo(POOL_ID),
  ]);
  if (wallet && !state.admin.equals(wallet.publicKey)) {
    throw new Error("Бұл әрекет үшін қойма әкімшісінің Devnet әмияны қажет.");
  }
  if (!poolAccount?.owner.equals(clmmProgram)) throw new Error("Raydium CLMM пулы Devnet-те табылмады.");
  const pool = PoolInfoLayout.decode(poolAccount.data);
  const aIsMint0 = pool.mintA.equals(TOKEN_MINT);
  const [mintA, mintB] = aIsMint0 ? [pool.mintA, pool.mintB] : [pool.mintB, pool.mintA];
  if (!mintA.equals(state.tokenMint) || !mintB.equals(state.tokenMintB)) {
    throw new Error("Пул мен қойманың токен жұбы сәйкес келмейді.");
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
  const nft = hasPosition(market) ? market.state.positionNftMint : null;
  const position = nft ? await readPositionData(nft) : null;
  return {
    balanceA: market.balanceA,
    balanceB: market.balanceB,
    decimalsA: market.decimalsA,
    decimalsB: market.decimalsB,
    tick: market.pool.tickCurrent,
    tickSpacing: market.pool.tickSpacing,
    nft: nft?.toBase58() ?? null,
    range: position ? { lower: position.tickLower, upper: position.tickUpper } : null,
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

export type SwapRequest = { text: string; aToB: boolean; toleranceBps: number };

async function estimateSwap(market: Market, { text, aToB, toleranceBps }: SwapRequest) {
  const { aIsMint0 } = market;
  if (!Number.isInteger(toleranceBps) || toleranceBps < 0 || toleranceBps > 500) {
    throw new Error("Ауытқу шегі 0–5% аралығында болуы керек.");
  }
  const amount = parseAmount(text, aToB ? market.decimalsA : market.decimalsB);
  if (amount <= 0n || amount > (aToB ? market.balanceA : market.balanceB)) {
    throw new Error("Айырбас сомасы қойма балансынан аспасын.");
  }
  const mint0IsInput = aIsMint0 === aToB;
  const raydium = await Raydium.load({
    connection,
    owner: market.state.admin,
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
    slippage: toleranceBps / 10_000,
    epochInfo: await raydium.fetchEpochInfo(),
  });
  const expected = quote.amountOut.amount.raw;
  const minimum = expected.muln(10_000 - toleranceBps).divn(10_000);
  if (!quote.allTrade || minimum.isZero()) throw new Error("Осы сомаға пулдың өтімділігі жеткіліксіз.");
  return {
    expected, minimum, amountIn, mint0IsInput, decimals: aToB ? market.decimalsB : market.decimalsA,
    remaining: [bitmap, ...quote.remainingAccounts.filter((key) => !key.equals(bitmap))],
  };
}

export async function quoteVaultSwap(request: SwapRequest) {
  const quote = await estimateSwap(await readMarket(), request);
  return {
    request, measuredAt: Date.now(), decimals: quote.decimals,
    expected: BigInt(quote.expected.toString()), minimum: BigInt(quote.minimum.toString()),
  };
}

export type SwapQuote = Awaited<ReturnType<typeof quoteVaultSwap>>;

export async function swapVault(wallet: BrowserWallet, approved: SwapQuote) {
  if (Date.now() - approved.measuredAt > 30_000) throw new Error("Баға есебін қайта жаңарт.");
  const { request } = approved;
  const market = await readMarket(wallet);
  const { pool } = market;
  const { expected, amountIn, mint0IsInput, remaining } = await estimateSwap(market, request);
  const minimum = new BN(approved.minimum.toString());
  if (minimum.lten(0) || expected.lt(minimum)) {
    throw new Error("Пул бағасы өзгерді. Жаңа есепті қарап, айырбасты қайта раста.");
  }
  return getProgram(wallet).methods.swap(amountIn, minimum, request.aToB)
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
  if (hasPosition(market)) throw new Error("Алдымен қоймадағы ашық позицияны жап.");
  const { tickSpacing, tickCurrent } = market.pool;
  if (!Number.isSafeInteger(tickLower) || !Number.isSafeInteger(tickUpper) ||
      tickLower < MIN_TICK || tickUpper > MAX_TICK ||
      tickLower % tickSpacing !== 0 || tickUpper % tickSpacing !== 0 ||
      !(tickLower < tickCurrent && tickCurrent < tickUpper)) {
    throw new Error(`Ағымдағы ${tickCurrent} тик диапазон ішінде, ал шекаралар ${tickSpacing} қадамына еселі болуы керек.`);
  }
  const maxA = parseAmount(maxAInput, market.decimalsA);
  const maxB = parseAmount(maxBInput, market.decimalsB);
  if (maxA <= 0n || maxB <= 0n || maxA > market.balanceA || maxB > market.balanceB) {
    throw new Error("TOKEN_A және TOKEN_B лимиттері нөлден үлкен болып, қойма балансынан аспауы керек.");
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

async function readPositionData(nft: PublicKey) {
  const [position, owner] = await Promise.all([
    connection.getAccountInfo(getPdaPersonalPositionAddress(clmmProgram, nft).publicKey),
    getAccount(connection, getAssociatedTokenAddressSync(nft, vaultPda, true, tokenProgram2022), "confirmed", tokenProgram2022),
  ]);
  if (!position?.owner.equals(clmmProgram) || !owner.owner.equals(vaultPda) ||
      !owner.mint.equals(nft) || owner.amount !== 1n) {
    throw new Error("Қоймаға тиесілі позиция NFT-і расталмады.");
  }
  const data = PositionInfoLayout.decode(position.data);
  if (!data.poolId.equals(POOL_ID) || !data.nftMint.equals(nft)) {
    throw new Error("Ашық позиция басқа пулға тиесілі.");
  }
  return data;
}

async function readPosition(wallet: BrowserWallet) {
  const market = await readMarket(wallet);
  if (!hasPosition(market)) throw new Error("Қойманың ашық позициясы жоқ.");
  const nft = market.state.positionNftMint;
  const data = await readPositionData(nft);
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
    throw new Error("Позицияны жауып, барлық TOKEN_B-ны TOKEN_A-ға айырбаста.");
  }
  return getProgram(wallet).methods.syncVault().accountsStrict(vaultAccounts(market, wallet)).rpc();
}
