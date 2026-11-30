use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
};
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token_2022::{spl_token_2022, Token2022};
use spl_token_2022::extension::StateWithExtensions;

const RAYDIUM_CLMM_DEVNET: Pubkey = pubkey!("DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH");
const MEMO_PROGRAM: Pubkey = pubkey!("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
use anchor_spl::token::{self, Approve, Burn, Mint, MintTo, Revoke, Token, TokenAccount, TransferChecked};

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
        require!(
            ctx.accounts.position_record.data_is_empty()
                && *ctx.accounts.position_record.owner == System::id(),
            VaultError::ClosePositionFirst
        );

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

    pub fn open_position<'info>(
        ctx: Context<'_, '_, '_, 'info, OpenPosition<'info>>,
        lower_tick: i32,
        upper_tick: i32,
        lower_array_start: i32,
        upper_array_start: i32,
        max_asset: u64,
        max_quote: u64,
        base_is_asset: bool,
    ) -> Result<()> {
        require!(lower_tick < upper_tick, VaultError::InvalidPositionRange);
        require!(max_asset > 0 && max_quote > 0, VaultError::ZeroAmount);
        let accounts = ctx.accounts;
        let vault = &accounts.vault;
        let max_balances = [(accounts.reserve.amount, max_asset), (accounts.quote_reserve.amount, max_quote)];
        require!(max_balances.iter().all(|(balance, max)| balance >= max), VaultError::PositionLimitAboveReserve);

        let asset_first = accounts.pool_first.mint == accounts.reserve.mint;
        let (first, second, first_mint, second_mint, first_max, second_max) = if asset_first {
            (&accounts.reserve, &accounts.quote_reserve, &accounts.asset_mint, &accounts.quote_mint, max_asset, max_quote)
        } else {
            (&accounts.quote_reserve, &accounts.reserve, &accounts.quote_mint, &accounts.asset_mint, max_quote, max_asset)
        };
        require_keys_eq!(accounts.pool_first.mint, first_mint.key(), VaultError::WrongSwapMint);
        require_keys_eq!(accounts.pool_second.mint, second_mint.key(), VaultError::WrongSwapMint);

        let seeds: &[&[u8]] = &[b"vault", vault.admin.as_ref(), vault.asset_mint.as_ref(), &[vault.bump]];
        let signer = &[seeds];
        let token_program = accounts.token_program.to_account_info();
        for (reserve, max) in [(first, first_max), (second, second_max)] {
            token::approve(
                CpiContext::new_with_signer(token_program.clone(), Approve {
                    to: reserve.to_account_info(),
                    delegate: accounts.admin.to_account_info(),
                    authority: vault.to_account_info(),
                }, signer),
                max,
            )?;
        }

        // Raydium OpenPositionWithToken22Nft uses the administrator as payer and
        // transfer delegate. The Vault PDA receives the Token-2022 position NFT.
        let mut metas = Vec::with_capacity(21);
        let mut infos = Vec::with_capacity(22);
        let mut push = |info: AccountInfo<'info>, writable: bool, signer: bool| {
            metas.push(AccountMeta {
                pubkey: *info.key,
                is_writable: writable,
                is_signer: signer,
            });
            infos.push(info);
        };
        push(accounts.admin.to_account_info(), true, true);
        push(vault.to_account_info(), false, false);
        push(accounts.nft_mint.to_account_info(), true, true);
        push(accounts.nft_account.to_account_info(), true, false);
        push(accounts.pool.to_account_info(), true, false);
        push(accounts.protocol_position.to_account_info(), true, false);
        push(accounts.lower_tick_array.to_account_info(), true, false);
        push(accounts.upper_tick_array.to_account_info(), true, false);
        push(accounts.personal_position.to_account_info(), true, false);
        push(first.to_account_info(), true, false);
        push(second.to_account_info(), true, false);
        push(accounts.pool_first.to_account_info(), true, false);
        push(accounts.pool_second.to_account_info(), true, false);
        push(accounts.rent.to_account_info(), false, false);
        push(accounts.system_program.to_account_info(), false, false);
        push(token_program.clone(), false, false);
        push(accounts.associated_token_program.to_account_info(), false, false);
        push(accounts.token_2022_program.to_account_info(), false, false);
        push(first_mint.to_account_info(), false, false);
        push(second_mint.to_account_info(), false, false);
        push(accounts.bitmap.to_account_info(), true, false);

        let mut data = Vec::with_capacity(59);
        data.extend_from_slice(&[77, 255, 174, 82, 125, 29, 201, 46]);
        for tick in [lower_tick, upper_tick, lower_array_start, upper_array_start] {
            data.extend_from_slice(&tick.to_le_bytes());
        }
        data.extend_from_slice(&0_u128.to_le_bytes());
        data.extend_from_slice(&first_max.to_le_bytes());
        data.extend_from_slice(&second_max.to_le_bytes());
        data.extend_from_slice(&[0, 1, u8::from(base_is_asset == asset_first)]);
        infos.push(accounts.clmm_program.to_account_info());
        invoke_signed(
            &Instruction { program_id: RAYDIUM_CLMM_DEVNET, accounts: metas, data },
            &infos,
            &[],
        )?;

        for reserve in [first, second] {
            token::revoke(CpiContext::new_with_signer(token_program.clone(), Revoke {
                source: reserve.to_account_info(),
                authority: vault.to_account_info(),
            }, signer))?;
        }
        require_keys_eq!(*accounts.personal_position.owner, RAYDIUM_CLMM_DEVNET);
        require_keys_eq!(*accounts.nft_account.owner, Token2022::id());
        let nft_info = accounts.nft_account.to_account_info();
        let nft_data = nft_info.try_borrow_data()?;
        let nft = StateWithExtensions::<spl_token_2022::state::Account>::unpack(&nft_data)?;
        require_keys_eq!(nft.base.owner, vault.key());
        require_keys_eq!(nft.base.mint, accounts.nft_mint.key());
        require!(nft.base.amount == 1, VaultError::InvalidPositionNft);

        accounts.reserve.reload()?;
        accounts.quote_reserve.reload()?;
        accounts.position_record.set_inner(PositionRecord {
            pair: accounts.pair.key(),
            personal_position: accounts.personal_position.key(),
            nft_mint: accounts.nft_mint.key(),
            nft_account: accounts.nft_account.key(),
            lower_tick,
            upper_tick,
        });
        accounts.pair.quote_exposure = true;
        accounts.vault.total_tokens = accounts.reserve.amount;
        Ok(())
    }

    pub fn collect_fees(ctx: Context<ManagePosition>) -> Result<()> {
        decrease_position(ctx.accounts, 0, 0, 0)?;
        ctx.accounts.reserve.reload()?;
        ctx.accounts.vault.total_tokens = ctx.accounts.reserve.amount;
        Ok(())
    }

    pub fn close_position(
        ctx: Context<ManagePosition>,
        min_asset: u64,
        min_quote: u64,
    ) -> Result<()> {
        let accounts = ctx.accounts;
        let liquidity = {
            let data = accounts.personal_position.try_borrow_data()?;
            require!(
                data.len() >= 97 && data[..8] == [70, 111, 150, 126, 230, 15, 25, 117],
                VaultError::InvalidRaydiumPosition
            );
            // Raydium layout: discriminator, bump, NFT mint, pool, two ticks, liquidity.
            let mut bytes = [0; 16];
            bytes.copy_from_slice(&data[81..97]);
            u128::from_le_bytes(bytes)
        };

        decrease_position(accounts, liquidity, min_asset, min_quote)?;
        close_raydium_position(accounts)?;
        accounts.reserve.reload()?;
        accounts.quote_reserve.reload()?;
        accounts.vault.total_tokens = accounts.reserve.amount;
        accounts.pair.quote_exposure = accounts.quote_reserve.amount != 0;
        accounts.position_record.close(accounts.admin.to_account_info())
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
    #[msg("Close any position and convert the quote reserve before deposits or withdrawals")]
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
    #[msg("Close the active liquidity position before swapping")]
    ClosePositionFirst,
    #[msg("The lower tick must be below the upper tick")]
    InvalidPositionRange,
    #[msg("Position token limits exceed the Vault reserve")]
    PositionLimitAboveReserve,
    #[msg("The Vault did not receive exactly one position NFT")]
    InvalidPositionNft,
    #[msg("Invalid Raydium personal position layout")]
    InvalidRaydiumPosition,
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
    /// CHECK: Canonical record PDA. Swaps require this address to be uninitialized.
    #[account(seeds = [b"position", pair.key().as_ref()], bump)]
    pub position_record: UncheckedAccount<'info>,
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

#[account]
#[derive(InitSpace)]
pub struct PositionRecord {
    pub pair: Pubkey,
    pub personal_position: Pubkey,
    pub nft_mint: Pubkey,
    pub nft_account: Pubkey,
    pub lower_tick: i32,
    pub upper_tick: i32,
}

#[derive(Accounts)]
pub struct OpenPosition<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, has_one = admin, has_one = asset_mint, has_one = reserve,
        seeds = [b"vault", vault.admin.as_ref(), asset_mint.key().as_ref()], bump = vault.bump)]
    pub vault: Account<'info, VaultState>,
    #[account(mut, has_one = vault, has_one = quote_mint, has_one = quote_reserve, has_one = pool,
        seeds = [b"pair", vault.key().as_ref()], bump)]
    pub pair: Account<'info, PairState>,
    #[account(init, payer = admin, space = 8 + PositionRecord::INIT_SPACE,
        seeds = [b"position", pair.key().as_ref()], bump)]
    pub position_record: Account<'info, PositionRecord>,
    pub asset_mint: Account<'info, Mint>,
    pub quote_mint: Account<'info, Mint>,
    #[account(mut, token::mint = asset_mint, token::authority = vault)]
    pub reserve: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = quote_mint, token::authority = vault)]
    pub quote_reserve: Box<Account<'info, TokenAccount>>,
    /// CHECK: Bound to the pair and checked by Raydium.
    #[account(mut, owner = RAYDIUM_CLMM_DEVNET)]
    pub pool: UncheckedAccount<'info>,
    #[account(mut, token::authority = pool)]
    pub pool_first: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::authority = pool)]
    pub pool_second: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub nft_mint: Signer<'info>,
    /// CHECK: Created by Raydium. Mint, amount and Vault ownership are verified after CPI.
    #[account(mut)]
    pub nft_account: UncheckedAccount<'info>,
    /// CHECK: Raydium initializes and validates the canonical personal position.
    #[account(mut)]
    pub personal_position: UncheckedAccount<'info>,
    /// CHECK: Raydium validates the protocol position account.
    #[account(mut)]
    pub protocol_position: UncheckedAccount<'info>,
    /// CHECK: Raydium checks the tick array address and range.
    #[account(mut)]
    pub lower_tick_array: UncheckedAccount<'info>,
    /// CHECK: Raydium checks the tick array address and range.
    #[account(mut)]
    pub upper_tick_array: UncheckedAccount<'info>,
    /// CHECK: Canonical Raydium tick bitmap extension for the selected pool.
    #[account(mut, owner = RAYDIUM_CLMM_DEVNET,
        seeds = [b"pool_tick_array_bitmap_extension", pool.key().as_ref()],
        bump, seeds::program = RAYDIUM_CLMM_DEVNET)]
    pub bitmap: UncheckedAccount<'info>,
    pub rent: Sysvar<'info, Rent>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub token_2022_program: Program<'info, Token2022>,
    /// CHECK: The address and executable flag identify Raydium CLMM on Devnet.
    #[account(address = RAYDIUM_CLMM_DEVNET, executable)]
    pub clmm_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct ManagePosition<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, has_one = admin, has_one = asset_mint, has_one = reserve,
        seeds = [b"vault", vault.admin.as_ref(), asset_mint.key().as_ref()], bump = vault.bump)]
    pub vault: Account<'info, VaultState>,
    #[account(mut, has_one = vault, has_one = quote_mint, has_one = quote_reserve, has_one = pool,
        seeds = [b"pair", vault.key().as_ref()], bump)]
    pub pair: Account<'info, PairState>,
    #[account(mut, has_one = pair, has_one = personal_position, has_one = nft_mint, has_one = nft_account,
        seeds = [b"position", pair.key().as_ref()], bump)]
    pub position_record: Account<'info, PositionRecord>,
    pub asset_mint: Account<'info, Mint>,
    pub quote_mint: Account<'info, Mint>,
    #[account(mut, token::mint = asset_mint, token::authority = vault)]
    pub reserve: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = quote_mint, token::authority = vault)]
    pub quote_reserve: Box<Account<'info, TokenAccount>>,
    /// CHECK: Bound to the pair and checked by Raydium.
    #[account(mut, owner = RAYDIUM_CLMM_DEVNET)]
    pub pool: UncheckedAccount<'info>,
    #[account(mut, token::authority = pool)]
    pub pool_first: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::authority = pool)]
    pub pool_second: Box<Account<'info, TokenAccount>>,
    /// CHECK: Bound to the stored record and owned by Token-2022.
    #[account(mut, owner = Token2022::id())]
    pub nft_mint: UncheckedAccount<'info>,
    /// CHECK: Bound to the record. Raydium checks the Vault's NFT ownership.
    #[account(mut, owner = Token2022::id())]
    pub nft_account: UncheckedAccount<'info>,
    /// CHECK: Bound to the record. The helper reads the Raydium position layout.
    #[account(mut, owner = RAYDIUM_CLMM_DEVNET)]
    pub personal_position: UncheckedAccount<'info>,
    /// CHECK: Raydium validates the protocol position account.
    #[account(mut)]
    pub protocol_position: UncheckedAccount<'info>,
    /// CHECK: Raydium checks the tick array address and range.
    #[account(mut)]
    pub lower_tick_array: UncheckedAccount<'info>,
    /// CHECK: Raydium checks the tick array address and range.
    #[account(mut)]
    pub upper_tick_array: UncheckedAccount<'info>,
    /// CHECK: Canonical Raydium tick bitmap extension for the selected pool.
    #[account(mut, owner = RAYDIUM_CLMM_DEVNET,
        seeds = [b"pool_tick_array_bitmap_extension", pool.key().as_ref()],
        bump, seeds::program = RAYDIUM_CLMM_DEVNET)]
    pub bitmap: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub token_2022_program: Program<'info, Token2022>,
    /// CHECK: Address and executable flag identify the SPL Memo program.
    #[account(address = MEMO_PROGRAM, executable)]
    pub memo_program: UncheckedAccount<'info>,
    /// CHECK: The address and executable flag identify Raydium CLMM on Devnet.
    #[account(address = RAYDIUM_CLMM_DEVNET, executable)]
    pub clmm_program: UncheckedAccount<'info>,
}

#[inline(never)]
fn decrease_position<'info>(
    a: &ManagePosition<'info>,
    liquidity: u128,
    min_asset: u64,
    min_quote: u64,
) -> Result<()> {
    let asset_first = a.pool_first.mint == a.asset_mint.key();
    let (first, second, mint_first, mint_second, min_first, min_second) = if asset_first {
        (&a.reserve, &a.quote_reserve, &a.asset_mint, &a.quote_mint, min_asset, min_quote)
    } else {
        (&a.quote_reserve, &a.reserve, &a.quote_mint, &a.asset_mint, min_quote, min_asset)
    };
    require_keys_eq!(a.pool_first.mint, mint_first.key(), VaultError::WrongSwapMint);
    require_keys_eq!(a.pool_second.mint, mint_second.key(), VaultError::WrongSwapMint);
    let mut metas = Vec::with_capacity(17);
    let mut infos = Vec::with_capacity(18);
    let mut push = |info: AccountInfo<'info>, writable, signer| {
        metas.push(AccountMeta { pubkey: *info.key, is_writable: writable, is_signer: signer });
        infos.push(info);
    };
    push(a.vault.to_account_info(), false, true);
    push(a.nft_account.to_account_info(), false, false);
    push(a.personal_position.to_account_info(), true, false);
    push(a.pool.to_account_info(), true, false);
    push(a.protocol_position.to_account_info(), true, false);
    push(a.pool_first.to_account_info(), true, false);
    push(a.pool_second.to_account_info(), true, false);
    push(a.lower_tick_array.to_account_info(), true, false);
    push(a.upper_tick_array.to_account_info(), true, false);
    push(first.to_account_info(), true, false);
    push(second.to_account_info(), true, false);
    push(a.token_program.to_account_info(), false, false);
    push(a.token_2022_program.to_account_info(), false, false);
    push(a.memo_program.to_account_info(), false, false);
    push(mint_first.to_account_info(), false, false);
    push(mint_second.to_account_info(), false, false);
    push(a.bitmap.to_account_info(), true, false);
    infos.push(a.clmm_program.to_account_info());

    let mut data = Vec::with_capacity(40);
    data.extend_from_slice(&[58, 127, 188, 62, 79, 82, 196, 96]);
    data.extend_from_slice(&liquidity.to_le_bytes());
    data.extend_from_slice(&min_first.to_le_bytes());
    data.extend_from_slice(&min_second.to_le_bytes());
    let v = &a.vault;
    let seeds: &[&[u8]] = &[b"vault", v.admin.as_ref(), v.asset_mint.as_ref(), &[v.bump]];
    invoke_signed(
        &Instruction { program_id: RAYDIUM_CLMM_DEVNET, accounts: metas, data },
        &infos,
        &[seeds],
    )?;
    Ok(())
}

#[inline(never)]
fn close_raydium_position(a: &ManagePosition<'_>) -> Result<()> {
    let v = &a.vault;
    let seeds: &[&[u8]] = &[b"vault", v.admin.as_ref(), v.asset_mint.as_ref(), &[v.bump]];
    let instruction = Instruction {
        program_id: RAYDIUM_CLMM_DEVNET,
        accounts: vec![
            AccountMeta::new(v.key(), true),
            AccountMeta::new(a.nft_mint.key(), false),
            AccountMeta::new(a.nft_account.key(), false),
            AccountMeta::new(a.personal_position.key(), false),
            AccountMeta::new_readonly(a.system_program.key(), false),
            AccountMeta::new_readonly(a.token_2022_program.key(), false),
        ],
        data: vec![123, 134, 81, 0, 49, 68, 98, 98],
    };
    invoke_signed(
        &instruction,
        &[
            v.to_account_info(), a.nft_mint.to_account_info(), a.nft_account.to_account_info(),
            a.personal_position.to_account_info(), a.system_program.to_account_info(),
            a.token_2022_program.to_account_info(), a.clmm_program.to_account_info(),
        ],
        &[seeds],
    )?;
    Ok(())
}
