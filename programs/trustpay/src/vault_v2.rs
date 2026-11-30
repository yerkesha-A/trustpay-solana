use crate::EscrowError as VaultV2Error;
use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, Mint, MintTo, Token, TokenAccount, TransferChecked};

#[account]
#[derive(InitSpace)]
pub struct VaultV2 {
    pub operator: Pubkey,
    pub mint_a: Pubkey,
    pub accounted_a: u64,
    pub accounted_b: u64,
    pub position_open: bool,
}

#[account]
#[derive(InitSpace)]
pub struct UserCard {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub deposited_a: u128,
    pub withdrawn_a: u128,
    pub withdrawn_b: u128,
    pub minted_shares: u128,
    pub burned_shares: u128,
}

#[derive(Accounts)]
pub struct InitializeVaultV2<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    pub mint_a: Account<'info, Mint>,
    #[account(init, payer = operator, space = 8 + VaultV2::INIT_SPACE,
        seeds = [b"liquidity_v2", operator.key().as_ref(), mint_a.key().as_ref()], bump)]
    pub vault: Account<'info, VaultV2>,
    #[account(seeds = [b"vault_authority", vault.key().as_ref()], bump)]
    pub authority: SystemAccount<'info>,
    #[account(init, payer = operator, seeds = [b"vault_shares", vault.key().as_ref()], bump,
        mint::decimals = mint_a.decimals, mint::authority = authority)]
    pub share_mint: Account<'info, Mint>,
    #[account(init, payer = operator, seeds = [b"vault_reserve", vault.key().as_ref(), mint_a.key().as_ref()], bump,
        token::mint = mint_a, token::authority = authority)]
    pub reserve_a: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct VaultV2Transfer<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    pub mint_a: Account<'info, Mint>,
    #[account(mut, has_one = mint_a, seeds = [b"liquidity_v2", vault.operator.as_ref(), mint_a.key().as_ref()], bump)]
    pub vault: Account<'info, VaultV2>,
    #[account(seeds = [b"vault_authority", vault.key().as_ref()], bump)]
    pub authority: SystemAccount<'info>,
    #[account(mut, seeds = [b"vault_shares", vault.key().as_ref()], bump, mint::authority = authority)]
    pub share_mint: Account<'info, Mint>,
    #[account(mut, seeds = [b"vault_reserve", vault.key().as_ref(), mint_a.key().as_ref()], bump,
        token::mint = mint_a, token::authority = authority)]
    pub reserve_a: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint_a, token::authority = owner)]
    pub user_tokens: Account<'info, TokenAccount>,
    #[account(mut, token::mint = share_mint, token::authority = owner)]
    pub user_shares: Account<'info, TokenAccount>,
    #[account(init_if_needed, payer = owner, space = 8 + UserCard::INIT_SPACE,
        seeds = [b"user_card", vault.key().as_ref(), owner.key().as_ref()], bump)]
    pub user_card: Account<'info, UserCard>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct FundVaultV2<'info> {
    pub donor: Signer<'info>,
    pub mint_a: Account<'info, Mint>,
    #[account(mut, has_one = mint_a, seeds = [b"liquidity_v2", vault.operator.as_ref(), mint_a.key().as_ref()], bump)]
    pub vault: Account<'info, VaultV2>,
    #[account(seeds = [b"vault_authority", vault.key().as_ref()], bump)]
    pub authority: SystemAccount<'info>,
    #[account(seeds = [b"vault_shares", vault.key().as_ref()], bump, mint::authority = authority)]
    pub share_mint: Account<'info, Mint>,
    #[account(mut, seeds = [b"vault_reserve", vault.key().as_ref(), mint_a.key().as_ref()], bump,
        token::mint = mint_a, token::authority = authority)]
    pub reserve_a: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint_a, token::authority = donor)]
    pub source: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

pub fn initialize(ctx: Context<InitializeVaultV2>) -> Result<()> {
    ctx.accounts.vault.operator = ctx.accounts.operator.key();
    ctx.accounts.vault.mint_a = ctx.accounts.mint_a.key();
    Ok(())
}

pub(crate) fn pro_rata(amount: u64, total: u64, denominator: u64) -> Result<u64> {
    require!(denominator > 0, VaultV2Error::InvalidShareState);
    let value = u128::from(amount) * u128::from(total) / u128::from(denominator);
    u64::try_from(value).map_err(|_| error!(VaultV2Error::Arithmetic))
}

fn validate_amount(amount: u64, output: u64, minimum: u64) -> Result<()> {
    require!(amount > 0 && output > 0, VaultV2Error::ZeroAmount);
    require!(minimum > 0 && output >= minimum, VaultV2Error::BelowMinimum);
    Ok(())
}

pub(crate) fn validate_backing(actual: u64, accounted: u64) -> Result<()> {
    require!(actual >= accounted, VaultV2Error::InvalidBacking);
    Ok(())
}

pub(crate) fn add(a: u64, b: u64) -> Result<u64> {
    a.checked_add(b)
        .ok_or_else(|| error!(VaultV2Error::Arithmetic))
}

pub(crate) fn accumulate(a: &mut u128, b: u64) -> Result<()> {
    *a = a
        .checked_add(u128::from(b))
        .ok_or(VaultV2Error::Arithmetic)?;
    Ok(())
}

pub(crate) fn bind_card(card: &mut UserCard, vault: Pubkey, owner: Pubkey) -> Result<()> {
    if card.vault == Pubkey::default() && card.owner == Pubkey::default() {
        card.vault = vault;
        card.owner = owner;
    }
    require_keys_eq!(card.vault, vault, VaultV2Error::InvalidCard);
    require_keys_eq!(card.owner, owner, VaultV2Error::InvalidCard);
    Ok(())
}

pub(crate) fn transfer_tokens<'info>(
    program: AccountInfo<'info>,
    mint: &Account<'info, Mint>,
    source: AccountInfo<'info>,
    destination: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    amount: u64,
    signer: &[&[&[u8]]],
) -> Result<()> {
    token::transfer_checked(
        CpiContext::new_with_signer(
            program,
            TransferChecked {
                from: source,
                mint: mint.to_account_info(),
                to: destination,
                authority,
            },
            signer,
        ),
        amount,
        mint.decimals,
    )
}

pub fn deposit(ctx: Context<VaultV2Transfer>, amount: u64, min_shares: u64) -> Result<()> {
    let a = ctx.accounts;
    require!(!a.vault.position_open, VaultV2Error::PositionActive);
    require!(a.vault.accounted_b == 0, VaultV2Error::UsePairWithdrawal);
    let reserve = a.vault.accounted_a;
    let supply = a.share_mint.supply;
    validate_backing(a.reserve_a.amount, reserve)?;
    let shares = match (reserve, supply) {
        (0, 0) => amount,
        (0, _) | (_, 0) => return err!(VaultV2Error::InvalidShareState),
        _ => pro_rata(amount, supply, reserve)?,
    };
    validate_amount(amount, shares, min_shares)?;
    require!(
        a.user_tokens.amount >= amount,
        VaultV2Error::InsufficientAssets
    );
    add(supply, shares)?;
    let vault = a.vault.key();
    bind_card(&mut a.user_card, vault, a.owner.key())?;
    a.vault.accounted_a = add(reserve, amount)?;
    accumulate(&mut a.user_card.deposited_a, amount)?;
    accumulate(&mut a.user_card.minted_shares, shares)?;
    transfer_tokens(
        a.token_program.to_account_info(),
        &a.mint_a,
        a.user_tokens.to_account_info(),
        a.reserve_a.to_account_info(),
        a.owner.to_account_info(),
        amount,
        &[],
    )?;
    let bump = [ctx.bumps.authority];
    let seeds: &[&[u8]] = &[b"vault_authority", vault.as_ref(), &bump];
    token::mint_to(
        CpiContext::new_with_signer(
            a.token_program.to_account_info(),
            MintTo {
                mint: a.share_mint.to_account_info(),
                to: a.user_shares.to_account_info(),
                authority: a.authority.to_account_info(),
            },
            &[seeds],
        ),
        shares,
    )
}

pub fn withdraw(ctx: Context<VaultV2Transfer>, shares: u64, min_assets: u64) -> Result<()> {
    let a = ctx.accounts;
    require!(!a.vault.position_open, VaultV2Error::PositionActive);
    require!(a.vault.accounted_b == 0, VaultV2Error::UsePairWithdrawal);
    let reserve = a.vault.accounted_a;
    validate_backing(a.reserve_a.amount, reserve)?;
    require!(
        shares <= a.user_shares.amount,
        VaultV2Error::InsufficientAssets
    );
    let assets = pro_rata(shares, reserve, a.share_mint.supply)?;
    validate_amount(shares, assets, min_assets)?;
    let vault = a.vault.key();
    bind_card(&mut a.user_card, vault, a.owner.key())?;
    a.vault.accounted_a = reserve
        .checked_sub(assets)
        .ok_or(VaultV2Error::Arithmetic)?;
    accumulate(&mut a.user_card.withdrawn_a, assets)?;
    accumulate(&mut a.user_card.burned_shares, shares)?;
    burn_shares(a, shares)?;
    let bump = [ctx.bumps.authority];
    let seeds: &[&[u8]] = &[b"vault_authority", vault.as_ref(), &bump];
    transfer_tokens(
        a.token_program.to_account_info(),
        &a.mint_a,
        a.reserve_a.to_account_info(),
        a.user_tokens.to_account_info(),
        a.authority.to_account_info(),
        assets,
        &[seeds],
    )
}

pub fn fund(ctx: Context<FundVaultV2>, amount: u64) -> Result<()> {
    let a = ctx.accounts;
    require!(!a.vault.position_open, VaultV2Error::PositionActive);
    require!(amount > 0, VaultV2Error::ZeroAmount);
    require!(
        a.share_mint.supply > 0 && a.vault.accounted_a > 0,
        VaultV2Error::InvalidShareState
    );
    validate_backing(a.reserve_a.amount, a.vault.accounted_a)?;
    a.vault.accounted_a = add(a.vault.accounted_a, amount)?;
    transfer_tokens(
        a.token_program.to_account_info(),
        &a.mint_a,
        a.source.to_account_info(),
        a.reserve_a.to_account_info(),
        a.donor.to_account_info(),
        amount,
        &[],
    )
}

pub(crate) fn burn_shares(a: &VaultV2Transfer, shares: u64) -> Result<()> {
    token::burn(
        CpiContext::new(
            a.token_program.to_account_info(),
            Burn {
                mint: a.share_mint.to_account_info(),
                from: a.user_shares.to_account_info(),
                authority: a.owner.to_account_info(),
            },
        ),
        shares,
    )
}
