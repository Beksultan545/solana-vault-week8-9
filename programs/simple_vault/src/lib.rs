use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
};
use anchor_spl::token_2022::Token2022;

const RAYDIUM_CLMM_DEVNET: Pubkey = pubkey!("DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH");
const MEMO_PROGRAM: Pubkey = pubkey!("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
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
        require_liquid_vault(&ctx.accounts.pair)?;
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
        require_liquid_vault(&ctx.accounts.pair)?;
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

    pub fn configure_pair(ctx: Context<ConfigurePair>) -> Result<()> {
        let vault = &ctx.accounts.vault;
        let quote_mint = ctx.accounts.quote_mint.key();
        require_keys_neq!(vault.asset_mint, quote_mint, VaultError::IdenticalMints);
        ctx.accounts.pair.set_inner(PairState {
            vault: vault.key(),
            quote_mint,
            pool: ctx.accounts.pool.key(),
            quote_exposure: false,
            quote_reserve: ctx.accounts.quote_reserve.key(),
        });
        Ok(())
    }
    pub fn swap<'info>(
        ctx: Context<'_, '_, '_, 'info, Swap<'info>>,
        amount_in: u64,
        min_amount_out: u64,
        asset_to_quote: bool,
    ) -> Result<()> {
        require!(amount_in > 0, VaultError::ZeroAmount);
        require!(min_amount_out > 0, VaultError::SwapMinimumRequired);

        let accounts = ctx.accounts;
        let (input, output, input_mint, output_mint) = if asset_to_quote {
            (&accounts.reserve, &accounts.quote_reserve, &accounts.asset_mint, &accounts.quote_mint)
        } else {
            (&accounts.quote_reserve, &accounts.reserve, &accounts.quote_mint, &accounts.asset_mint)
        };
        require_keys_eq!(accounts.pool_input.mint, input_mint.key(), VaultError::WrongSwapMint);
        require_keys_eq!(accounts.pool_output.mint, output_mint.key(), VaultError::WrongSwapMint);

        let input_before = input.amount;
        let output_before = output.amount;
        let vault = &accounts.vault;
        let fixed = [
            (vault.to_account_info(), false, true),
            (accounts.amm_config.to_account_info(), false, false),
            (accounts.pool.to_account_info(), true, false),
            (input.to_account_info(), true, false),
            (output.to_account_info(), true, false),
            (accounts.pool_input.to_account_info(), true, false),
            (accounts.pool_output.to_account_info(), true, false),
            (accounts.observation.to_account_info(), true, false),
            (accounts.token_program.to_account_info(), false, false),
            (accounts.token_2022_program.to_account_info(), false, false),
            (accounts.memo_program.to_account_info(), false, false),
            (input_mint.to_account_info(), false, false),
            (output_mint.to_account_info(), false, false),
        ];
        let mut metas = Vec::with_capacity(fixed.len() + ctx.remaining_accounts.len());
        let mut infos = Vec::with_capacity(metas.capacity() + 1);
        for (info, writable, signer) in fixed {
            metas.push(if writable {
                AccountMeta::new(*info.key, signer)
            } else {
                AccountMeta::new_readonly(*info.key, signer)
            });
            infos.push(info);
        }
        for info in ctx.remaining_accounts {
            require_keys_eq!(*info.owner, RAYDIUM_CLMM_DEVNET, VaultError::InvalidTickArray);
            metas.push(AccountMeta::new(*info.key, false));
            infos.push(info.clone());
        }
        infos.push(accounts.clmm_program.to_account_info());

        // Raydium SwapV2 wire format. Zero price limit uses Raydium's default.
        let mut data = [0_u8; 41];
        data[..8].copy_from_slice(&[43, 4, 237, 11, 26, 201, 30, 98]);
        data[8..16].copy_from_slice(&amount_in.to_le_bytes());
        data[16..24].copy_from_slice(&min_amount_out.to_le_bytes());
        data[40] = 1;
        let seeds: &[&[u8]] = &[b"vault", vault.admin.as_ref(), vault.asset_mint.as_ref(), &[vault.bump]];
        invoke_signed(
            &Instruction { program_id: RAYDIUM_CLMM_DEVNET, accounts: metas, data: data.to_vec() },
            &infos,
            &[seeds],
        )?;

        accounts.reserve.reload()?;
        accounts.quote_reserve.reload()?;
        let (input_after, output_after) = if asset_to_quote {
            (accounts.reserve.amount, accounts.quote_reserve.amount)
        } else {
            (accounts.quote_reserve.amount, accounts.reserve.amount)
        };
        require!(input_before.checked_sub(input_after) == Some(amount_in), VaultError::PartialSwap);
        require!(
            output_after.checked_sub(output_before).is_some_and(|out| out >= min_amount_out),
            VaultError::SwapBelowMinimum
        );
        accounts.pair.quote_exposure = accounts.quote_reserve.amount != 0;
        accounts.vault.total_tokens = accounts.reserve.amount;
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

    /// CHECK: Canonical PDA. The handler checks its owner and deserializes it if present.
    #[account(seeds = [b"pair", vault.key().as_ref()], bump)]
    pub pair: UncheckedAccount<'info>,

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
    #[msg("The second token must differ from the vault asset")]
    IdenticalMints,
    #[msg("Convert the quote reserve back to the asset before deposits or withdrawals")]
    VaultInQuote,
    #[msg("Swap requires a positive minimum output")]
    SwapMinimumRequired,
    #[msg("Pool token accounts do not match the selected swap direction")]
    WrongSwapMint,
    #[msg("Tick accounts must belong to Raydium CLMM on Devnet")]
    InvalidTickArray,
    #[msg("Swap did not spend the full requested input")]
    PartialSwap,
    #[msg("Swap returned less than the minimum output")]
    SwapBelowMinimum,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    pub user: Signer<'info>,
    pub asset_mint: Account<'info, Mint>,

    #[account(mut, has_one = asset_mint, has_one = reserve, has_one = share_mint,
        seeds = [b"vault", vault.admin.as_ref(), asset_mint.key().as_ref()], bump = vault.bump)]
    pub vault: Account<'info, VaultState>,

    /// CHECK: Canonical PDA. The handler checks its owner and deserializes it if present.
    #[account(seeds = [b"pair", vault.key().as_ref()], bump)]
    pub pair: UncheckedAccount<'info>,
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

#[derive(Accounts)]
pub struct ConfigurePair<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        has_one = admin,
        seeds = [b"vault", vault.admin.as_ref(), vault.asset_mint.as_ref()],
        bump = vault.bump,
    )]
    pub vault: Account<'info, VaultState>,
    pub quote_mint: Account<'info, Mint>,
    /// CHECK: Owned by Raydium. The Raydium CPI checks the pool's fields during swaps.
    #[account(owner = RAYDIUM_CLMM_DEVNET)]
    pub pool: UncheckedAccount<'info>,

    #[account(
        init,
        payer = admin,
        space = 8 + PairState::INIT_SPACE,
        seeds = [b"pair", vault.key().as_ref()],
        bump,
    )]
    pub pair: Account<'info, PairState>,

    #[account(
        init,
        payer = admin,
        seeds = [b"quote_reserve", vault.key().as_ref()],
        bump,
        token::mint = quote_mint,
        token::authority = vault,
    )]
    pub quote_reserve: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct PairState {
    pub vault: Pubkey,
    pub quote_mint: Pubkey,
    pub quote_reserve: Pubkey,
    pub pool: Pubkey,
    pub quote_exposure: bool,
}

fn require_liquid_vault(pair: &UncheckedAccount<'_>) -> Result<()> {
    let info = pair.to_account_info();
    if info.data_is_empty() && *info.owner == System::id() {
        return Ok(());
    }
    require_keys_eq!(*info.owner, crate::ID);
    let data = info.try_borrow_data()?;
    let state = PairState::try_deserialize(&mut &data[..])?;
    require!(!state.quote_exposure, VaultError::VaultInQuote);
    Ok(())
}

#[derive(Accounts)]
pub struct Swap<'info> {
    pub admin: Signer<'info>,
    #[account(mut, has_one = admin, has_one = asset_mint, has_one = reserve,
        seeds = [b"vault", vault.admin.as_ref(), asset_mint.key().as_ref()], bump = vault.bump)]
    pub vault: Account<'info, VaultState>,
    #[account(mut, has_one = vault, has_one = quote_mint, has_one = quote_reserve, has_one = pool,
        seeds = [b"pair", vault.key().as_ref()], bump)]
    pub pair: Account<'info, PairState>,
    pub asset_mint: Account<'info, Mint>,
    pub quote_mint: Account<'info, Mint>,
    #[account(mut, token::mint = asset_mint, token::authority = vault)]
    pub reserve: Account<'info, TokenAccount>,
    #[account(mut, token::mint = quote_mint, token::authority = vault)]
    pub quote_reserve: Account<'info, TokenAccount>,
    /// CHECK: Pool address is bound to PairState and Raydium checks pool contents.
    #[account(mut, owner = RAYDIUM_CLMM_DEVNET)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: Raydium CPI validates the pool's configuration address.
    #[account(owner = RAYDIUM_CLMM_DEVNET)]
    pub amm_config: UncheckedAccount<'info>,
    /// CHECK: Raydium CPI validates the pool's observation address.
    #[account(mut, owner = RAYDIUM_CLMM_DEVNET)]
    pub observation: UncheckedAccount<'info>,
    #[account(mut, token::authority = pool)]
    pub pool_input: Account<'info, TokenAccount>,
    #[account(mut, token::authority = pool)]
    pub pool_output: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub token_2022_program: Program<'info, Token2022>,
    /// CHECK: Address and executable flag identify the SPL Memo program.
    #[account(address = MEMO_PROGRAM, executable)]
    pub memo_program: UncheckedAccount<'info>,
    /// CHECK: Address and executable flag identify the Devnet Raydium CLMM program.
    #[account(address = RAYDIUM_CLMM_DEVNET, executable)]
    pub clmm_program: UncheckedAccount<'info>,
}
