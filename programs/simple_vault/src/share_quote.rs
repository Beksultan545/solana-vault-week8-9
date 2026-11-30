use anchor_lang::prelude::*;

use crate::VaultError;

/// Both inputs fit in u64, so their product fits in u128 before rounding down.
fn scale(value: u64, numerator: u64, denominator: u64) -> Result<u64> {
    let quotient = (u128::from(value) * u128::from(numerator))
        .checked_div(u128::from(denominator))
        .ok_or(VaultError::MathOverflow)?;
    u64::try_from(quotient).map_err(|_| VaultError::MathOverflow.into())
}

pub fn deposit(amount: u64, total_tokens: u64, total_shares: u64, min: u64) -> Result<u64> {
    let shares = if total_tokens == 0 || total_shares == 0 {
        amount
    } else {
        scale(amount, total_shares, total_tokens)?
    };
    require!(shares > 0, VaultError::SharesTooSmall);
    require_gte!(shares, min, VaultError::ShareMinimumNotMet);
    Ok(shares)
}

pub fn withdraw(shares: u64, total_tokens: u64, total_shares: u64, min: u64) -> Result<u64> {
    require!(total_shares > 0, VaultError::VaultEmpty);
    require_gte!(total_shares, shares, VaultError::ExcessShares);
    let tokens = scale(shares, total_tokens, total_shares)?;
    require!(tokens > 0, VaultError::WithdrawTooSmall);
    require_gte!(tokens, min, VaultError::TokenMinimumNotMet);
    Ok(tokens)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_deposit_has_one_to_one_price() {
        assert_eq!(deposit(10, 0, 0, 10).unwrap(), 10);
    }

    #[test]
    fn deposit_minimum_uses_rounded_shares() {
        assert_eq!(deposit(111, 1100, 1000, 100).unwrap(), 100);
        assert!(deposit(111, 1100, 1000, 101).is_err());
        assert!(deposit(1, 1100, 1000, 0).is_err());
        assert!(deposit(u64::MAX, 1, 2, 0).is_err());
    }

    #[test]
    fn partial_and_full_redemption_respect_minimum() {
        assert_eq!(withdraw(3, 11, 10, 3).unwrap(), 3);
        assert_eq!(withdraw(10, 11, 10, 11).unwrap(), 11);
        assert!(withdraw(3, 11, 10, 4).is_err());
        assert!(withdraw(11, 11, 10, 0).is_err());
        assert!(withdraw(1, 11, 0, 0).is_err());
    }
}
