use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, Mint, MintTo, Token, TokenAccount, TransferChecked};

declare_id!("9wLovZn9u7zSX7cfXKwQNae5VcHz1vs3hUr3kvwMgeRa");

#[program]
pub mod simple_vault {
    use super::*;

    pub fn initialize_vault(ctx: Context<InitializeVault>) -> Result<()> {
        ctx.accounts.vault.set_inner(VaultState {
            admin: ctx.accounts.admin.key(),
            asset_mint: ctx.accounts.asset_mint.key(),
            reserve: ctx.accounts.reserve.key(),
            share_mint: ctx.accounts.share_mint.key(),
            total_tokens: 0,
            total_shares: 0,
            bump: ctx.bumps.vault,
        });
        Ok(())
    }

    pub fn create_user_card(ctx: Context<CreateUserCard>) -> Result<()> {
        ctx.accounts.card.set_inner(UserCard {
            vault: ctx.accounts.vault.key(),
            owner: ctx.accounts.user.key(),
            tokens_deposited: 0,
            shares_received: 0,
            bump: ctx.bumps.card,
        });
        Ok(())
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64, min_shares: u64) -> Result<()> {
        require!(amount > 0, VaultError::ZeroAmount);
        let accounts = ctx.accounts;
        let reserves = accounts.reserve.amount;
        let supply = accounts.share_mint.supply;
        let shares = match (reserves, supply) {
            (_, 0) => amount,
            (0, _) => return err!(VaultError::EmptyReserve),
            _ => u64::try_from(u128::from(amount) * u128::from(supply) / u128::from(reserves))
                .map_err(|_| error!(VaultError::Overflow))?,
        };
        require!(shares > 0 && shares >= min_shares, VaultError::InsufficientShares);

        let total_tokens = add(reserves, amount)?;
        let total_shares = add(supply, shares)?;
        let deposited = add(accounts.card.tokens_deposited, amount)?;
        let received = add(accounts.card.shares_received, shares)?;

        token::transfer_checked(
            CpiContext::new(accounts.token_program.to_account_info(), TransferChecked {
                from: accounts.user_tokens.to_account_info(),
                to: accounts.reserve.to_account_info(),
                mint: accounts.asset_mint.to_account_info(),
                authority: accounts.user.to_account_info(),
            }),
            amount,
            accounts.asset_mint.decimals,
        )?;

        let vault = &accounts.vault;
        let bump = [vault.bump];
        let seeds: &[&[u8]] = &[b"vault", vault.admin.as_ref(), vault.asset_mint.as_ref(), &bump];
        token::mint_to(
            CpiContext::new_with_signer(accounts.token_program.to_account_info(), MintTo {
                mint: accounts.share_mint.to_account_info(),
                to: accounts.user_shares.to_account_info(),
                authority: vault.to_account_info(),
            }, &[seeds]),
            shares,
        )?;

        accounts.vault.total_tokens = total_tokens;
        accounts.vault.total_shares = total_shares;
        accounts.card.tokens_deposited = deposited;
        accounts.card.shares_received = received;
        Ok(())
    }

    pub fn withdraw(ctx: Context<Withdraw>, shares: u64, min_tokens: u64) -> Result<()> {
        require!(shares > 0, VaultError::ZeroShares);
        let accounts = ctx.accounts;
        let supply = accounts.share_mint.supply;
        require!(
            shares <= supply && shares <= accounts.user_shares.amount,
            VaultError::NotEnoughSharesToWithdraw
        );

        let balance = accounts.reserve.amount;
        // shares <= supply, so the result fits in u64 and cannot exceed balance.
        let tokens = (u128::from(shares) * u128::from(balance) / u128::from(supply)) as u64;
        require!(tokens > 0 && tokens >= min_tokens, VaultError::MinimumNotMet);

        let token_program = accounts.token_program.to_account_info();
        token::burn(
            CpiContext::new(token_program.clone(), Burn {
                mint: accounts.share_mint.to_account_info(),
                from: accounts.user_shares.to_account_info(),
                authority: accounts.user.to_account_info(),
            }),
            shares,
        )?;

        let vault = &accounts.vault;
        let bump = [vault.bump];
        let seeds: &[&[u8]] = &[b"vault", vault.admin.as_ref(), vault.asset_mint.as_ref(), &bump];
        token::transfer_checked(
            CpiContext::new_with_signer(token_program, TransferChecked {
                from: accounts.reserve.to_account_info(),
                to: accounts.user_tokens.to_account_info(),
                mint: accounts.asset_mint.to_account_info(),
                authority: vault.to_account_info(),
            }, &[seeds]),
            tokens,
            accounts.asset_mint.decimals,
        )?;

        accounts.vault.total_tokens = balance - tokens;
        accounts.vault.total_shares = supply - shares;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitializeVault<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    pub asset_mint: Account<'info, Mint>,

    #[account(
        init,
        payer = admin,
        space = 8 + VaultState::INIT_SPACE,
        seeds = [b"vault", admin.key().as_ref(), asset_mint.key().as_ref()],
        bump,
    )]
    pub vault: Account<'info, VaultState>,

    #[account(
        init,
        payer = admin,
        seeds = [b"reserve", vault.key().as_ref()],
        bump,
        token::mint = asset_mint,
        token::authority = vault,
    )]
    pub reserve: Account<'info, TokenAccount>,

    #[account(
        init,
        payer = admin,
        seeds = [b"shares", vault.key().as_ref()],
        bump,
        mint::decimals = asset_mint.decimals,
        mint::authority = vault,
    )]
    pub share_mint: Account<'info, Mint>,

    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub rent: Sysvar<'info, Rent>,
}

#[account]
#[derive(InitSpace)]
pub struct VaultState {
    pub admin: Pubkey,
    pub asset_mint: Pubkey,
    pub reserve: Pubkey,
    pub share_mint: Pubkey,
    pub total_tokens: u64,
    pub total_shares: u64,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct CreateUserCard<'info> {
    #[account(
        seeds = [b"vault", vault.admin.as_ref(), vault.asset_mint.as_ref()],
        bump = vault.bump,
    )]
    pub vault: Account<'info, VaultState>,

    #[account(mut)]
    pub user: Signer<'info>,

    #[account(
        init,
        payer = user,
        space = 8 + UserCard::INIT_SPACE,
        seeds = [b"card", vault.key().as_ref(), user.key().as_ref()],
        bump,
    )]
    pub card: Account<'info, UserCard>,

    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct UserCard {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub tokens_deposited: u64,
    pub shares_received: u64,
    pub bump: u8,
}

fn add(left: u64, right: u64) -> Result<u64> {
    left.checked_add(right).ok_or_else(|| error!(VaultError::Overflow))
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    pub user: Signer<'info>,
    pub asset_mint: Account<'info, Mint>,

    #[account(mut, has_one = asset_mint, has_one = reserve, has_one = share_mint,
        seeds = [b"vault", vault.admin.as_ref(), asset_mint.key().as_ref()], bump = vault.bump)]
    pub vault: Account<'info, VaultState>,

    #[account(mut, has_one = vault, constraint = card.owner == user.key(),
        seeds = [b"card", vault.key().as_ref(), user.key().as_ref()], bump = card.bump)]
    pub card: Account<'info, UserCard>,

    #[account(mut, token::mint = asset_mint, token::authority = vault)]
    pub reserve: Account<'info, TokenAccount>,
    #[account(mut, mint::authority = vault)]
    pub share_mint: Account<'info, Mint>,
    #[account(mut, token::mint = asset_mint, token::authority = user)]
    pub user_tokens: Account<'info, TokenAccount>,
    #[account(mut, token::mint = share_mint, token::authority = user)]
    pub user_shares: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[error_code]
pub enum VaultError {
    #[msg("Deposit amount must be positive")]
    ZeroAmount,
    #[msg("Outstanding shares have no assets in reserve")]
    EmptyReserve,
    #[msg("Deposit does not meet the minimum shares")]
    InsufficientShares,
    #[msg("Amount exceeds the supported range")]
    Overflow,
    #[msg("Withdrawal shares must be positive")]
    ZeroShares,
    #[msg("Not enough shares to withdraw")]
    NotEnoughSharesToWithdraw,
    #[msg("Withdrawal does not meet the token minimum")]
    MinimumNotMet,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    pub user: Signer<'info>,
    pub asset_mint: Account<'info, Mint>,

    #[account(mut, has_one = asset_mint, has_one = reserve, has_one = share_mint,
        seeds = [b"vault", vault.admin.as_ref(), asset_mint.key().as_ref()], bump = vault.bump)]
    pub vault: Account<'info, VaultState>,
    #[account(mut, token::mint = asset_mint, token::authority = vault)]
    pub reserve: Account<'info, TokenAccount>,
    #[account(mut, mint::authority = vault)]
    pub share_mint: Account<'info, Mint>,
    #[account(mut, token::mint = asset_mint, token::authority = user)]
    pub user_tokens: Account<'info, TokenAccount>,
    #[account(mut, token::mint = share_mint, token::authority = user)]
    pub user_shares: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}
