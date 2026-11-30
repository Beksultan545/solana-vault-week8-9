import { describe, expect, it } from "vitest";
import { estimateOrder, recommendTicks } from "./portfolio";

describe("account preview", () => {
  it("uses raw units, comma input and the actual share ratio", () => {
    expect(estimateOrder("deposit", "1,1", 2, 200n, 1100n, 1000n)).toEqual({ amount: 110n, result: 100n });
  });

  it("prevents overspending and estimates that round down to zero", () => {
    expect(estimateOrder("deposit", "2", 0, 1n, 0n, 0n)).toHaveProperty("error");
    expect(estimateOrder("withdraw", "1", 0, 1n, 1n, 10n)).toHaveProperty("error");
    expect(estimateOrder("withdraw", "2", 0, 3n, 2n, 1n)).toHaveProperty("error");
  });

  it("uses share units for withdrawals even if the asset precision differs", () => {
    expect(estimateOrder("withdraw", "0.000002", 6, 3n, 100n, 10n)).toEqual({ amount: 2n, result: 20n });
  });
});

describe("market range suggestion", () => {
  it("rounds a negative market tick down to a grid point and surrounds it", () => {
    expect(recommendTicks(-1, 60, 2, -443636, 443636)).toEqual({ lower: -180, upper: 120 });
  });

  it("stays inside Raydium's supported grid and rejects impossible ranges", () => {
    expect(recommendTicks(443505, 60, 2, -443636, 443636)).toEqual({ lower: 443340, upper: 443580 });
    expect(recommendTicks(443590, 60, 2, -443636, 443636)).toBeNull();
  });
});
