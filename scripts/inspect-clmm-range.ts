import { Connection, PublicKey } from "@solana/web3.js";
import {
  DEVNET_PROGRAM_ID, LiquidityMath, PoolInfoLayout, PositionInfoLayout, SqrtPriceMath,
  getPdaPersonalPositionAddress,
} from "@raydium-io/raydium-sdk-v2";

const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const explorer = (address: PublicKey) => `https://explorer.solana.com/address/${address.toBase58()}?cluster=devnet`;

function printAmount(raw: string, decimals: number) {
  if (decimals === 0) return raw;
  const padded = raw.padStart(decimals + 1, "0");
  return `${padded.slice(0, -decimals)}.${padded.slice(-decimals)}`;
}

async function main() {
  const [poolArg, nftArg] = process.argv.slice(2);
  if (!poolArg || !nftArg) throw new Error("Қолдану: yarn inspect-range <POOL_ADDRESS> <POSITION_NFT_MINT>");
  const program = DEVNET_PROGRAM_ID.CLMM_PROGRAM_ID;
  const poolAddress = new PublicKey(poolArg);
  const nft = new PublicKey(nftArg);
  const positionAddress = getPdaPersonalPositionAddress(program, nft).publicKey;
  const rpc = new Connection(process.env.DEVNET_RPC || "https://api.devnet.solana.com", "confirmed");
  if (await rpc.getGenesisHash() !== GENESIS) throw new Error("Solana Devnet RPC қажет.");

  const { context, value: [poolInfo, positionInfo] } =
    await rpc.getMultipleAccountsInfoAndContext([poolAddress, positionAddress]);
  if (!poolInfo?.owner.equals(program) || !positionInfo?.owner.equals(program)) {
    throw new Error("Пул немесе ашық CLMM позициясы Devnet-те табылмады.");
  }
  const pool = PoolInfoLayout.decode(poolInfo.data);
  const position = PositionInfoLayout.decode(positionInfo.data);
  if (!position.poolId.equals(poolAddress) || !position.nftMint.equals(nft)) {
    throw new Error("Позиция осы пулға немесе NFT mint-ке сәйкес келмейді.");
  }

  const { tickLower, tickUpper, liquidity } = position;
  const sqrtLower = SqrtPriceMath.getSqrtPriceX64FromTick(tickLower);
  const sqrtUpper = SqrtPriceMath.getSqrtPriceX64FromTick(tickUpper);
  const price = (sqrt: typeof sqrtLower) =>
    SqrtPriceMath.sqrtPriceX64ToPrice(sqrt, pool.mintDecimalsA, pool.mintDecimalsB).toFixed(10);
  const { amountA, amountB } = LiquidityMath.getAmountsFromLiquidity(
    pool.sqrtPriceX64, sqrtLower, sqrtUpper, liquidity, false,
  );
  const tick = pool.tickCurrent;
  const status = tick < tickLower ? "Диапазоннан төмен"
    : tick >= tickUpper ? "Диапазоннан жоғары" : "Диапазонда";

  console.log("Slot:", context.slot, "·", status);
  console.table({
    "Төменгі шек": { tick: tickLower, "mintA үшін mintB": price(sqrtLower) },
    "Ағымдағы баға": { tick, "mintA үшін mintB": price(pool.sqrtPriceX64) },
    "Жоғарғы шек": { tick: tickUpper, "mintA үшін mintB": price(sqrtUpper) },
  });
  console.log("Позициядағы болжамды токендер (комиссиясыз):");
  console.table([
    { mint: pool.mintA.toBase58(), balance: printAmount(amountA.toString(), pool.mintDecimalsA) },
    { mint: pool.mintB.toBase58(), balance: printAmount(amountB.toString(), pool.mintDecimalsB) },
  ]);
  console.log("Позиция:", explorer(positionAddress));
  console.log("Пул:", explorer(poolAddress));
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
