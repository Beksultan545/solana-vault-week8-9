import { formatAmount, parseAmount } from "./amount";
import { previewShares, previewWithdraw } from "./math";

const MAX_U64 = (1n << 64n) - 1n;

export function estimateOrder(
  mode: "deposit" | "withdraw",
  input: string,
  decimals: number,
  available: bigint,
  totalTokens: bigint,
  totalShares: bigint,
) {
  if (!input.trim()) return null;

  let amount: bigint;
  try {
    amount = parseAmount(input, decimals);
  } catch {
    return { error: `Санды енгіз. Үтірден кейін ең көбі ${decimals} таңба.` } as const;
  }

  if (amount <= 0n) return { error: "Нөлден үлкен мән енгіз." } as const;
  if (amount > available || amount > MAX_U64) return { error: "Қолжетімді баланстан асып кетті." } as const;
  if (mode === "withdraw" && amount > totalShares) return { error: "Шығару мөлшері қоймадағы үлестер санынан көп." } as const;

  const result = mode === "deposit"
    ? previewShares(amount, totalTokens, totalShares)
    : previewWithdraw(amount, totalTokens, totalShares);
  if (result === 0n) return { error: "Бұл сома тым аз. Нәтиже нөлге дөңгелектенеді." } as const;
  if (result > MAX_U64) return { error: "Нәтиже рұқсат етілген шектен асып кетті." } as const;
  return { amount, result } as const;
}

export function recommendTicks(current: number, spacing: number, steps: number, min: number, max: number) {
  const center = Math.floor(current / spacing) * spacing;
  const lower = Math.max(Math.ceil(min / spacing) * spacing, center - spacing * steps);
  const upper = Math.min(Math.floor(max / spacing) * spacing, center + spacing * (steps + 1));
  return lower < current && current < upper ? { lower, upper } : null;
}

export function displayWithUnit(amount: bigint, decimals: number, symbol: string) {
  return `${formatAmount(amount, decimals)} ${symbol}`;
}
