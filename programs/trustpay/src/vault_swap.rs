use crate::vault_v2::{
    self, __client_accounts_vault_v2_transfer, __cpi_client_accounts_vault_v2_transfer, VaultV2,
    VaultV2Transfer, VaultV2TransferBumps,
};
use crate::EscrowError;
use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};
use raydium_cpmm_cpi::{
    cpi,
    program::RaydiumCpmm,
    states::{AmmConfig, ObservationState, PoolState},
};

#[account]
#[derive(InitSpace)]
pub struct VaultStrategy {
    pub vault: Pubkey,
    pub mint_b: Pubkey,
    pub cpmm_pool: Pubkey,
}

#[derive(Accounts)]
pub struct ConfigureVaultSwap<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(has_one = operator)]
    pub vault: Account<'info, VaultV2>,
    #[account(seeds = [b"vault_authority", vault.key().as_ref()], bump)]
    pub authority: SystemAccount<'info>,
    pub mint_b: Account<'info, Mint>,
    #[account(init, payer = operator, space = 8 + VaultStrategy::INIT_SPACE,
        seeds = [b"vault_strategy", vault.key().as_ref()], bump)]
    pub strategy: Account<'info, VaultStrategy>,
    #[account(init, payer = operator, seeds = [b"vault_reserve", vault.key().as_ref(), mint_b.key().as_ref()], bump,
        token::mint = mint_b, token::authority = authority)]
    pub reserve_b: Account<'info, TokenAccount>,
    pub pool: AccountLoader<'info, PoolState>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SwapVault<'info> {
    pub operator: Signer<'info>,
    pub mint_a: Box<Account<'info, Mint>>,
    pub mint_b: Box<Account<'info, Mint>>,
    #[account(mut, has_one = mint_a, has_one = operator)]
    pub vault: Account<'info, VaultV2>,
    #[account(has_one = vault, has_one = mint_b, seeds = [b"vault_strategy", vault.key().as_ref()], bump)]
    pub strategy: Account<'info, VaultStrategy>,
    #[account(seeds = [b"vault_authority", vault.key().as_ref()], bump)]
    pub authority: SystemAccount<'info>,
    #[account(seeds = [b"vault_shares", vault.key().as_ref()], bump, mint::authority = authority)]
    pub share_mint: Box<Account<'info, Mint>>,
    #[account(mut, seeds = [b"vault_reserve", vault.key().as_ref(), mint_a.key().as_ref()], bump,
        token::mint = mint_a, token::authority = authority)]
    pub reserve_a: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"vault_reserve", vault.key().as_ref(), mint_b.key().as_ref()], bump,
        token::mint = mint_b, token::authority = authority)]
    pub reserve_b: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = strategy.cpmm_pool)]
    pub pool: AccountLoader<'info, PoolState>,
    pub amm_config: Box<Account<'info, AmmConfig>>,
    /// CHECK: Fixed authority PDA of the validated Raydium program.
    #[account(seeds = [raydium_cpmm_cpi::AUTH_SEED.as_bytes()], bump, seeds::program = raydium)]
    pub pool_authority: UncheckedAccount<'info>,
    #[account(mut, token::mint = mint_a, token::authority = pool_authority)]
    pub pool_a: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = mint_b, token::authority = pool_authority)]
    pub pool_b: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub observation: AccountLoader<'info, ObservationState>,
    pub raydium: Program<'info, RaydiumCpmm>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct WithdrawVaultPair<'info> {
    pub base: VaultV2Transfer<'info>,
    pub mint_b: Box<Account<'info, Mint>>,
    #[account(seeds = [b"vault_strategy", base.vault.key().as_ref()], bump,
        has_one = mint_b, constraint = strategy.vault == base.vault.key())]
    pub strategy: Account<'info, VaultStrategy>,
    #[account(mut, seeds = [b"vault_reserve", base.vault.key().as_ref(), mint_b.key().as_ref()], bump,
        token::mint = mint_b, token::authority = base.authority)]
    pub reserve_b: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = mint_b, token::authority = base.owner)]
    pub user_b: Box<Account<'info, TokenAccount>>,
}

pub fn configure(ctx: Context<ConfigureVaultSwap>) -> Result<()> {
    let a = ctx.accounts;
    let pool = a.pool.load()?;
    let pair = (pool.token_0_mint, pool.token_1_mint);
    let mints = (a.vault.mint_a, a.mint_b.key());
    require!(
        mints.0 != mints.1 && (pair == mints || pair == (mints.1, mints.0)),
        EscrowError::InvalidStrategyPool
    );
    require!(
        pool.token_0_program == anchor_spl::token::ID
            && pool.token_1_program == anchor_spl::token::ID,
        EscrowError::InvalidStrategyPool
    );
    a.strategy.set_inner(VaultStrategy {
        vault: a.vault.key(),
        mint_b: mints.1,
        cpmm_pool: a.pool.key(),
    });
    Ok(())
}

fn net(balance: u64, fees: [u64; 3]) -> Result<u64> {
    fees.into_iter().try_fold(balance, |amount, fee| {
        amount
            .checked_sub(fee)
            .ok_or_else(|| error!(EscrowError::InvalidStrategyPool))
    })
}

pub(crate) fn validate_deadline(deadline: i64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(
        deadline >= now && deadline <= now.saturating_add(120),
        EscrowError::InvalidStrategyDeadline
    );
    Ok(())
}

pub fn swap(
    ctx: Context<SwapVault>,
    a_to_b: bool,
    amount: u64,
    minimum: u64,
    slippage_bps: u16,
    deadline: i64,
) -> Result<()> {
    let a = ctx.accounts;
    require!(!a.vault.position_open, EscrowError::PositionActive);
    validate_deadline(deadline)?;
    require!(
        amount > 0 && minimum > 0 && (1..=500).contains(&slippage_bps),
        EscrowError::InvalidSwapLimit
    );
    require!(a.share_mint.supply > 0, EscrowError::InvalidShareState);
    vault_v2::validate_backing(a.reserve_a.amount, a.vault.accounted_a)?;
    vault_v2::validate_backing(a.reserve_b.amount, a.vault.accounted_b)?;
    let (net_a, net_b) = {
        let p = a.pool.load()?;
        require_keys_eq!(
            p.amm_config,
            a.amm_config.key(),
            EscrowError::InvalidStrategyPool
        );
        require_keys_eq!(
            p.observation_key,
            a.observation.key(),
            EscrowError::InvalidStrategyPool
        );
        require!(
            p.token_0_program == anchor_spl::token::ID
                && p.token_1_program == anchor_spl::token::ID,
            EscrowError::InvalidStrategyPool
        );
        let mints = (a.mint_a.key(), a.mint_b.key());
        let pool_mints = (p.token_0_mint, p.token_1_mint);
        let pool_vaults = (p.token_0_vault, p.token_1_vault);
        let fees_0 = [
            p.protocol_fees_token_0,
            p.fund_fees_token_0,
            p.creator_fees_token_0,
        ];
        let fees_1 = [
            p.protocol_fees_token_1,
            p.fund_fees_token_1,
            p.creator_fees_token_1,
        ];
        if pool_mints == mints && pool_vaults == (a.pool_a.key(), a.pool_b.key()) {
            (net(a.pool_a.amount, fees_0)?, net(a.pool_b.amount, fees_1)?)
        } else {
            require!(
                pool_mints == (mints.1, mints.0) && pool_vaults == (a.pool_b.key(), a.pool_a.key()),
                EscrowError::InvalidStrategyPool
            );
            (net(a.pool_a.amount, fees_1)?, net(a.pool_b.amount, fees_0)?)
        }
    };
    let (available, net_in, net_out) = if a_to_b {
        (a.vault.accounted_a, net_a, net_b)
    } else {
        (a.vault.accounted_b, net_b, net_a)
    };
    require!(amount <= available, EscrowError::InsufficientAssets);
    let spot = vault_v2::pro_rata(amount, net_out, net_in)?;
    let floor = vault_v2::pro_rata(spot, 10_000 - u64::from(slippage_bps), 10_000)?;
    let limit = minimum.max(floor);
    let (input, output, pool_in, pool_out, mint_in, mint_out) = if a_to_b {
        (
            &mut a.reserve_a,
            &mut a.reserve_b,
            &a.pool_a,
            &a.pool_b,
            &a.mint_a,
            &a.mint_b,
        )
    } else {
        (
            &mut a.reserve_b,
            &mut a.reserve_a,
            &a.pool_b,
            &a.pool_a,
            &a.mint_b,
            &a.mint_a,
        )
    };
    let before = (input.amount, output.amount);
    let key = a.vault.key();
    let bump = [ctx.bumps.authority];
    let seeds: &[&[u8]] = &[b"vault_authority", key.as_ref(), &bump];
    cpi::swap_base_input(
        CpiContext::new_with_signer(
            a.raydium.to_account_info(),
            cpi::accounts::Swap {
                payer: a.authority.to_account_info(),
                authority: a.pool_authority.to_account_info(),
                amm_config: a.amm_config.to_account_info(),
                pool_state: a.pool.to_account_info(),
                input_token_account: input.to_account_info(),
                output_token_account: output.to_account_info(),
                input_vault: pool_in.to_account_info(),
                output_vault: pool_out.to_account_info(),
                input_token_program: a.token_program.to_account_info(),
                output_token_program: a.token_program.to_account_info(),
                input_token_mint: mint_in.to_account_info(),
                output_token_mint: mint_out.to_account_info(),
                observation_state: a.observation.to_account_info(),
            },
            &[seeds],
        ),
        amount,
        limit,
    )?;
    input.reload()?;
    output.reload()?;
    let received = output
        .amount
        .checked_sub(before.1)
        .ok_or(EscrowError::InvalidStrategyDelta)?;
    require!(
        before.0.checked_sub(input.amount) == Some(amount) && received >= limit,
        EscrowError::InvalidStrategyDelta
    );
    if a_to_b {
        a.vault.accounted_a -= amount;
        a.vault.accounted_b = vault_v2::add(a.vault.accounted_b, received)?;
    } else {
        a.vault.accounted_b -= amount;
        a.vault.accounted_a = vault_v2::add(a.vault.accounted_a, received)?;
    }
    Ok(())
}

pub fn withdraw_pair(
    ctx: Context<WithdrawVaultPair>,
    shares: u64,
    min_a: u64,
    min_b: u64,
) -> Result<()> {
    let a = ctx.accounts;
    let base = &mut a.base;
    require!(!base.vault.position_open, EscrowError::PositionActive);
    require!(
        shares > 0 && shares <= base.user_shares.amount,
        EscrowError::InsufficientAssets
    );
    vault_v2::validate_backing(base.reserve_a.amount, base.vault.accounted_a)?;
    vault_v2::validate_backing(a.reserve_b.amount, base.vault.accounted_b)?;
    let output_a = vault_v2::pro_rata(shares, base.vault.accounted_a, base.share_mint.supply)?;
    let output_b = vault_v2::pro_rata(shares, base.vault.accounted_b, base.share_mint.supply)?;
    require!(output_a > 0 || output_b > 0, EscrowError::ZeroAmount);
    require!(
        output_a >= min_a && output_b >= min_b,
        EscrowError::BelowMinimum
    );
    let key = base.vault.key();
    vault_v2::bind_card(&mut base.user_card, key, base.owner.key())?;
    vault_v2::accumulate(&mut base.user_card.withdrawn_a, output_a)?;
    vault_v2::accumulate(&mut base.user_card.withdrawn_b, output_b)?;
    vault_v2::accumulate(&mut base.user_card.burned_shares, shares)?;
    base.vault.accounted_a -= output_a;
    base.vault.accounted_b -= output_b;
    vault_v2::burn_shares(base, shares)?;
    let bump = [ctx.bumps.base.authority];
    let seeds: &[&[u8]] = &[b"vault_authority", key.as_ref(), &bump];
    for (mint, reserve, destination, output) in [
        (
            &base.mint_a,
            base.reserve_a.to_account_info(),
            base.user_tokens.to_account_info(),
            output_a,
        ),
        (
            &*a.mint_b,
            a.reserve_b.to_account_info(),
            a.user_b.to_account_info(),
            output_b,
        ),
    ] {
        if output > 0 {
            vault_v2::transfer_tokens(
                base.token_program.to_account_info(),
                mint,
                reserve,
                destination,
                base.authority.to_account_info(),
                output,
                &[seeds],
            )?;
        }
    }
    Ok(())
}
