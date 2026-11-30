use crate::vault_swap::{validate_deadline, VaultStrategy};
use crate::vault_v2::{self, VaultV2};
use crate::EscrowError;
use anchor_lang::{prelude::*, Discriminator};
use anchor_spl::{
    associated_token::{get_associated_token_address, AssociatedToken},
    memo::Memo,
    metadata::Metadata,
    token::{Mint, Token, TokenAccount},
    token_2022::Token2022,
};
use raydium_clmm_cpi::{
    cpi,
    program::RaydiumClmm,
    states::{
        PersonalPositionState, PoolState, POOL_TICK_ARRAY_BITMAP_SEED, POSITION_SEED,
        TICK_ARRAY_SEED, TICK_ARRAY_SIZE,
    },
};
use std::cell::Ref;

#[account]
#[derive(InitSpace)]
pub struct VaultClmm {
    pub vault: Pubkey,
    pub pool: Pubkey,
    pub nft_mint: Pubkey,
    pub next_position: u64,
}

#[derive(Accounts)]
pub struct ConfigureVaultClmm<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(has_one = operator)]
    pub vault: Account<'info, VaultV2>,
    #[account(has_one = vault, seeds = [b"vault_strategy", vault.key().as_ref()], bump)]
    pub strategy: Account<'info, VaultStrategy>,
    #[account(init, payer = operator, space = 8 + VaultClmm::INIT_SPACE,
        seeds = [b"vault_clmm", vault.key().as_ref()], bump)]
    pub clmm: Account<'info, VaultClmm>,
    /// CHECK: Owner and CLMM discriminator are checked before decoding.
    #[account(owner = raydium_clmm_cpi::ID)]
    pub pool: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClmmAccounts<'info> {
    pub operator: Signer<'info>,
    pub mint_a: Box<Account<'info, Mint>>,
    pub mint_b: Box<Account<'info, Mint>>,
    #[account(mut, has_one = mint_a, has_one = operator)]
    pub vault: Box<Account<'info, VaultV2>>,
    #[account(has_one = vault, has_one = mint_b, seeds = [b"vault_strategy", vault.key().as_ref()], bump)]
    pub strategy: Box<Account<'info, VaultStrategy>>,
    #[account(mut, has_one = vault, has_one = pool, seeds = [b"vault_clmm", vault.key().as_ref()], bump)]
    pub clmm: Box<Account<'info, VaultClmm>>,
    #[account(mut, seeds = [b"vault_authority", vault.key().as_ref()], bump)]
    pub authority: SystemAccount<'info>,
    #[account(seeds = [b"vault_shares", vault.key().as_ref()], bump, mint::authority = authority)]
    pub share_mint: Box<Account<'info, Mint>>,
    #[account(mut, seeds = [b"vault_reserve", vault.key().as_ref(), mint_a.key().as_ref()], bump,
        token::mint = mint_a, token::authority = authority)]
    pub reserve_a: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"vault_reserve", vault.key().as_ref(), mint_b.key().as_ref()], bump,
        token::mint = mint_b, token::authority = authority)]
    pub reserve_b: Box<Account<'info, TokenAccount>>,
    /// CHECK: Owner, CLMM discriminator and configured address are checked.
    #[account(mut, owner = raydium_clmm_cpi::ID)]
    pub pool: UncheckedAccount<'info>,
    #[account(mut, token::authority = pool)]
    pub pool_0: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::authority = pool)]
    pub pool_1: Box<Account<'info, TokenAccount>>,
    /// CHECK: Validated against the pool and lower tick before CPI.
    #[account(mut)]
    pub lower_array: UncheckedAccount<'info>,
    /// CHECK: Validated against the pool and upper tick before CPI.
    #[account(mut)]
    pub upper_array: UncheckedAccount<'info>,
    /// CHECK: Canonical compatibility account for this pair of ticks.
    pub protocol_position: UncheckedAccount<'info>,
    /// CHECK: Canonical CLMM bitmap extension for the configured pool.
    #[account(mut, seeds = [POOL_TICK_ARRAY_BITMAP_SEED.as_bytes(), pool.key().as_ref()],
        bump, seeds::program = raydium, owner = raydium.key())]
    pub bitmap: UncheckedAccount<'info>,
    pub raydium: Program<'info, RaydiumClmm>,
    pub token_program: Program<'info, Token>,
    pub token_program_2022: Program<'info, Token2022>,
}

#[derive(Accounts)]
pub struct OpenVaultPosition<'info> {
    pub base: ClmmAccounts<'info>,
    /// CHECK: Fresh NFT mint PDA signed by TrustPay and initialized by Raydium.
    #[account(mut, seeds = [b"vault_nft", base.vault.key().as_ref(), &base.clmm.next_position.to_le_bytes()],
        bump, owner = System::id())]
    pub nft_mint: UncheckedAccount<'info>,
    /// CHECK: Must be the authority's ATA. Created by Raydium.
    #[account(mut)]
    pub nft_account: UncheckedAccount<'info>,
    /// CHECK: Must be the personal position PDA. Created by Raydium.
    #[account(mut)]
    pub personal_position: UncheckedAccount<'info>,
    /// CHECK: The metadata PDA is validated even when metadata creation is disabled.
    #[account(mut)]
    pub metadata: UncheckedAccount<'info>,
    pub rent: Sysvar<'info, Rent>,
    pub system_program: Program<'info, System>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub metadata_program: Program<'info, Metadata>,
}

#[derive(Accounts)]
pub struct UpdateVaultPosition<'info> {
    pub base: ClmmAccounts<'info>,
    #[account(token::authority = base.authority)]
    pub nft_account: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub personal_position: Box<Account<'info, PersonalPositionState>>,
    pub memo_program: Program<'info, Memo>,
}

#[derive(Accounts)]
pub struct CloseVaultPosition<'info> {
    pub operator: Signer<'info>,
    #[account(mut, has_one = operator)]
    pub vault: Account<'info, VaultV2>,
    #[account(mut, has_one = vault, has_one = nft_mint,
        seeds = [b"vault_clmm", vault.key().as_ref()], bump)]
    pub clmm: Account<'info, VaultClmm>,
    #[account(mut, seeds = [b"vault_authority", vault.key().as_ref()], bump)]
    pub authority: SystemAccount<'info>,
    #[account(mut)]
    pub nft_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::authority = authority, token::mint = nft_mint)]
    pub nft_account: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub personal_position: Box<Account<'info, PersonalPositionState>>,
    pub raydium: Program<'info, RaydiumClmm>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct RebalanceArgs {
    pub lower: i32,
    pub upper: i32,
    pub old_liquidity: u128,
    pub liquidity: u128,
    pub min_a: u64,
    pub min_b: u64,
    pub max_a: u64,
    pub max_b: u64,
    pub deadline: i64,
}

#[derive(Accounts)]
pub struct RebalanceVaultPosition<'info> {
    pub base: ClmmAccounts<'info>,
    #[account(mut, address = base.clmm.nft_mint)]
    pub old_nft_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::authority = base.authority, token::mint = old_nft_mint)]
    pub old_nft_account: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub old_position: Box<Account<'info, PersonalPositionState>>,
    /// CHECK: Fresh mint PDA signed by TrustPay.
    #[account(mut, seeds = [b"vault_nft", base.vault.key().as_ref(), &base.clmm.next_position.to_le_bytes()],
        bump, owner = System::id())]
    pub nft_mint: UncheckedAccount<'info>,
    /// CHECK: Validated as the authority's canonical ATA.
    #[account(mut)]
    pub nft_account: UncheckedAccount<'info>,
    /// CHECK: Validated as Raydium's personal position PDA.
    #[account(mut)]
    pub personal_position: UncheckedAccount<'info>,
    /// CHECK: Validated against the new lower tick.
    #[account(mut)]
    pub new_lower_array: UncheckedAccount<'info>,
    /// CHECK: Validated against the new upper tick.
    #[account(mut)]
    pub new_upper_array: UncheckedAccount<'info>,
    /// CHECK: Validated against the new range.
    pub new_protocol_position: UncheckedAccount<'info>,
    /// CHECK: Validated as the new NFT metadata PDA.
    #[account(mut)]
    pub metadata: UncheckedAccount<'info>,
    pub rent: Sysvar<'info, Rent>,
    pub system_program: Program<'info, System>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub metadata_program: Program<'info, Metadata>,
    pub memo_program: Program<'info, Memo>,
}

fn load_pool<'a>(account: &'a UncheckedAccount) -> Result<Ref<'a, PoolState>> {
    let data = account.try_borrow_data()?;
    let size = PoolState::DISCRIMINATOR.len();
    require!(
        data.starts_with(PoolState::DISCRIMINATOR),
        EscrowError::InvalidStrategyPool
    );
    Ref::filter_map(data, |bytes| {
        let body = bytes.get(size..size + std::mem::size_of::<PoolState>())?;
        bytemuck::try_from_bytes(body).ok()
    })
    .map_err(|_| error!(EscrowError::InvalidStrategyPool))
}

fn pool_order(pool: &PoolState, mint_a: Pubkey, mint_b: Pubkey) -> Result<bool> {
    require!(
        pool.reward_infos
            .into_iter()
            .all(|r| r.token_mint == Pubkey::default()),
        EscrowError::InvalidStrategyPool
    );
    let order = (pool.token_mint_0, pool.token_mint_1);
    require!(
        order == (mint_a, mint_b) || order == (mint_b, mint_a),
        EscrowError::InvalidStrategyPool
    );
    Ok(order.0 == mint_a)
}

pub fn configure(ctx: Context<ConfigureVaultClmm>) -> Result<()> {
    let a = ctx.accounts;
    let pool = load_pool(&a.pool)?;
    pool_order(&pool, a.vault.mint_a, a.strategy.mint_b)?;
    a.clmm.vault = a.vault.key();
    a.clmm.pool = a.pool.key();
    Ok(())
}

fn address(seeds: &[&[u8]], program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(seeds, program).0
}

struct Range {
    lower_start: i32,
    upper_start: i32,
    native_order: bool,
}

struct TickAccounts<'info> {
    lower: AccountInfo<'info>,
    upper: AccountInfo<'info>,
    protocol: AccountInfo<'info>,
}

impl<'info> ClmmAccounts<'info> {
    fn ticks(&self) -> TickAccounts<'info> {
        TickAccounts {
            lower: self.lower_array.to_account_info(),
            upper: self.upper_array.to_account_info(),
            protocol: self.protocol_position.to_account_info(),
        }
    }
}

fn validate_range(a: &ClmmAccounts, ticks: &TickAccounts, lower: i32, upper: i32) -> Result<Range> {
    let p = load_pool(&a.pool)?;
    let native_order = pool_order(&p, a.mint_a.key(), a.mint_b.key())?;
    let (mint_0, mint_1) = if native_order {
        (a.mint_a.key(), a.mint_b.key())
    } else {
        (a.mint_b.key(), a.mint_a.key())
    };
    require!(
        (p.token_vault_0, p.token_vault_1) == (a.pool_0.key(), a.pool_1.key())
            && (a.pool_0.mint, a.pool_1.mint) == (mint_0, mint_1),
        EscrowError::InvalidStrategyPool
    );
    let spacing = i32::from(p.tick_spacing);
    require!(
        spacing > 0
            && lower >= -443636
            && upper <= 443636
            && lower < upper
            && lower % spacing == 0
            && upper % spacing == 0,
        EscrowError::InvalidPosition
    );
    let stride = TICK_ARRAY_SIZE * spacing;
    let range = Range {
        lower_start: lower.div_euclid(stride) * stride,
        upper_start: upper.div_euclid(stride) * stride,
        native_order,
    };
    let pool = a.pool.key();
    let raydium = a.raydium.key();
    for (key, start) in [
        (ticks.lower.key(), range.lower_start),
        (ticks.upper.key(), range.upper_start),
    ] {
        require_keys_eq!(
            key,
            address(
                &[
                    TICK_ARRAY_SEED.as_bytes(),
                    pool.as_ref(),
                    &start.to_be_bytes()
                ],
                &raydium
            ),
            EscrowError::InvalidPosition
        );
    }
    require_keys_eq!(
        ticks.protocol.key(),
        address(
            &[
                POSITION_SEED.as_bytes(),
                pool.as_ref(),
                &lower.to_le_bytes(),
                &upper.to_le_bytes()
            ],
            &raydium
        ),
        EscrowError::InvalidPosition
    );
    vault_v2::validate_backing(a.reserve_a.amount, a.vault.accounted_a)?;
    vault_v2::validate_backing(a.reserve_b.amount, a.vault.accounted_b)?;
    Ok(range)
}

fn validate_position(
    a: &VaultClmm,
    state: &PersonalPositionState,
    key: Pubkey,
    nft: &TokenAccount,
    nft_key: Pubkey,
    authority: Pubkey,
) -> Result<()> {
    require!(
        a.nft_mint != Pubkey::default()
            && a.nft_mint == state.nft_mint
            && a.pool == state.pool_id
            && nft.owner == authority
            && nft.mint == a.nft_mint
            && nft.amount == 1
            && !nft.is_frozen(),
        EscrowError::InvalidPosition
    );
    require_keys_eq!(
        nft_key,
        get_associated_token_address(&authority, &a.nft_mint),
        EscrowError::InvalidPosition
    );
    require_keys_eq!(
        key,
        address(
            &[POSITION_SEED.as_bytes(), a.nft_mint.as_ref()],
            &raydium_clmm_cpi::ID
        ),
        EscrowError::InvalidPosition
    );
    Ok(())
}

fn ordered<T>(native: bool, a: T, b: T) -> (T, T) {
    if native {
        (a, b)
    } else {
        (b, a)
    }
}

fn update_reserves(
    a: &mut ClmmAccounts,
    before: (u64, u64),
    adding: bool,
    limit: (u64, u64),
) -> Result<()> {
    a.reserve_a.reload()?;
    a.reserve_b.reload()?;
    let vault: &mut VaultV2 = &mut a.vault;
    for (accounted, old, new, limit) in [
        (
            &mut vault.accounted_a,
            before.0,
            a.reserve_a.amount,
            limit.0,
        ),
        (
            &mut vault.accounted_b,
            before.1,
            a.reserve_b.amount,
            limit.1,
        ),
    ] {
        if adding {
            let delta = old
                .checked_sub(new)
                .ok_or(EscrowError::InvalidStrategyDelta)?;
            require!(delta <= limit, EscrowError::InvalidStrategyDelta);
            *accounted = accounted
                .checked_sub(delta)
                .ok_or(EscrowError::InsufficientAssets)?;
        } else {
            let delta = new
                .checked_sub(old)
                .ok_or(EscrowError::InvalidStrategyDelta)?;
            require!(delta >= limit, EscrowError::InvalidStrategyDelta);
            *accounted = vault_v2::add(*accounted, delta)?;
        }
    }
    Ok(())
}

pub fn open(
    ctx: Context<OpenVaultPosition>,
    lower: i32,
    upper: i32,
    liquidity: u128,
    max_a: u64,
    max_b: u64,
    deadline: i64,
) -> Result<()> {
    validate_deadline(deadline)?;
    let a = ctx.accounts;
    let position = NewPosition {
        ticks: a.base.ticks(),
        nft_mint: a.nft_mint.to_account_info(),
        nft_account: a.nft_account.to_account_info(),
        personal_position: a.personal_position.to_account_info(),
        metadata: a.metadata.to_account_info(),
        rent: a.rent.to_account_info(),
        system_program: a.system_program.to_account_info(),
        associated_token_program: a.associated_token_program.to_account_info(),
        metadata_program: a.metadata_program.to_account_info(),
    };
    open_position(
        &mut a.base,
        position,
        lower,
        upper,
        liquidity,
        (max_a, max_b),
        ctx.bumps.base.authority,
        ctx.bumps.nft_mint,
    )
}

struct NewPosition<'info> {
    ticks: TickAccounts<'info>,
    nft_mint: AccountInfo<'info>,
    nft_account: AccountInfo<'info>,
    personal_position: AccountInfo<'info>,
    metadata: AccountInfo<'info>,
    rent: AccountInfo<'info>,
    system_program: AccountInfo<'info>,
    associated_token_program: AccountInfo<'info>,
    metadata_program: AccountInfo<'info>,
}

#[inline(never)]
fn open_position<'info>(
    base: &mut ClmmAccounts<'info>,
    a: NewPosition<'info>,
    lower: i32,
    upper: i32,
    liquidity: u128,
    limits: (u64, u64),
    authority_bump: u8,
    nft_bump: u8,
) -> Result<()> {
    let (max_a, max_b) = limits;
    require!(
        !base.vault.position_open && base.clmm.nft_mint == Pubkey::default(),
        EscrowError::PositionAlreadyOpen
    );
    require!(
        liquidity > 0
            && liquidity <= i128::MAX as u128
            && base.share_mint.supply > 0
            && max_a <= base.vault.accounted_a
            && max_b <= base.vault.accounted_b,
        EscrowError::InvalidPosition
    );
    let range = validate_range(base, &a.ticks, lower, upper)?;
    let nft = a.nft_mint.key();
    require_keys_eq!(
        a.nft_account.key(),
        get_associated_token_address(&base.authority.key(), &nft),
        EscrowError::InvalidPosition
    );
    require_keys_eq!(
        a.personal_position.key(),
        address(
            &[POSITION_SEED.as_bytes(), nft.as_ref()],
            &base.raydium.key()
        ),
        EscrowError::InvalidPosition
    );
    let metadata_id = a.metadata_program.key();
    require_keys_eq!(
        a.metadata.key(),
        address(
            &[b"metadata", metadata_id.as_ref(), nft.as_ref()],
            &metadata_id
        ),
        EscrowError::InvalidPosition
    );
    let before = (base.reserve_a.amount, base.reserve_b.amount);
    let key = base.vault.key();
    let bump = [authority_bump];
    let seeds: &[&[u8]] = &[b"vault_authority", key.as_ref(), &bump];
    let nft_bump = [nft_bump];
    let nonce = base.clmm.next_position.to_le_bytes();
    let mint_seeds: &[&[u8]] = &[b"vault_nft", key.as_ref(), &nonce, &nft_bump];
    let signer = &[seeds, mint_seeds][..];
    let (token_account_0, token_account_1) = ordered(
        range.native_order,
        base.reserve_a.to_account_info(),
        base.reserve_b.to_account_info(),
    );
    let (vault_0_mint, vault_1_mint) = ordered(
        range.native_order,
        base.mint_a.to_account_info(),
        base.mint_b.to_account_info(),
    );
    let (max_0, max_1) = ordered(range.native_order, max_a, max_b);
    cpi::open_position_v2(
        CpiContext::new_with_signer(
            base.raydium.to_account_info(),
            cpi::accounts::OpenPositionV2 {
                payer: base.authority.to_account_info(),
                position_nft_owner: base.authority.to_account_info(),
                position_nft_mint: a.nft_mint.to_account_info(),
                position_nft_account: a.nft_account.to_account_info(),
                metadata_account: a.metadata.to_account_info(),
                pool_state: base.pool.to_account_info(),
                protocol_position: a.ticks.protocol,
                tick_array_lower: a.ticks.lower,
                tick_array_upper: a.ticks.upper,
                personal_position: a.personal_position.to_account_info(),
                token_account_0,
                token_account_1,
                token_vault_0: base.pool_0.to_account_info(),
                token_vault_1: base.pool_1.to_account_info(),
                rent: a.rent.to_account_info(),
                system_program: a.system_program.to_account_info(),
                token_program: base.token_program.to_account_info(),
                associated_token_program: a.associated_token_program.to_account_info(),
                metadata_program: a.metadata_program.to_account_info(),
                token_program_2022: base.token_program_2022.to_account_info(),
                vault_0_mint,
                vault_1_mint,
            },
            signer,
        )
        .with_remaining_accounts(vec![base.bitmap.to_account_info()]),
        lower,
        upper,
        range.lower_start,
        range.upper_start,
        liquidity,
        max_0,
        max_1,
        false,
        None,
    )?;
    base.clmm.nft_mint = nft;
    base.clmm.next_position = vault_v2::add(base.clmm.next_position, 1)?;
    let nft_data = a.nft_account.try_borrow_data()?;
    let nft_state = TokenAccount::try_deserialize(&mut &nft_data[..])?;
    let position_data = a.personal_position.try_borrow_data()?;
    let position = PersonalPositionState::try_deserialize(&mut &position_data[..])?;
    require!(
        a.nft_account.owner == &anchor_spl::token::ID
            && a.personal_position.owner == &base.raydium.key()
            && (
                position.tick_lower_index,
                position.tick_upper_index,
                position.liquidity
            ) == (lower, upper, liquidity),
        EscrowError::InvalidPosition
    );
    validate_position(
        &base.clmm,
        &position,
        a.personal_position.key(),
        &nft_state,
        a.nft_account.key(),
        base.authority.key(),
    )?;
    base.vault.position_open = true;
    update_reserves(base, before, true, (max_a, max_b))
}

pub fn update(
    ctx: Context<UpdateVaultPosition>,
    adding: bool,
    liquidity: u128,
    limit_a: u64,
    limit_b: u64,
    deadline: i64,
) -> Result<()> {
    validate_deadline(deadline)?;
    let a = ctx.accounts;
    let base = &mut a.base;
    let position = &a.personal_position;
    require!(
        base.vault.position_open && liquidity <= i128::MAX as u128,
        EscrowError::InvalidPosition
    );
    validate_position(
        &base.clmm,
        position,
        position.key(),
        &a.nft_account,
        a.nft_account.key(),
        base.authority.key(),
    )?;
    let range = validate_range(
        base,
        &base.ticks(),
        position.tick_lower_index,
        position.tick_upper_index,
    )?;
    let before = (base.reserve_a.amount, base.reserve_b.amount);
    let (account_0, account_1) = ordered(
        range.native_order,
        base.reserve_a.to_account_info(),
        base.reserve_b.to_account_info(),
    );
    let (vault_0_mint, vault_1_mint) = ordered(
        range.native_order,
        base.mint_a.to_account_info(),
        base.mint_b.to_account_info(),
    );
    let (limit_0, limit_1) = ordered(range.native_order, limit_a, limit_b);
    let key = base.vault.key();
    let bump = [ctx.bumps.base.authority];
    let seeds: &[&[u8]] = &[b"vault_authority", key.as_ref(), &bump];
    let signer = &[seeds][..];
    if adding {
        require!(
            liquidity > 0
                && limit_a <= base.vault.accounted_a
                && limit_b <= base.vault.accounted_b
                && base.share_mint.supply > 0,
            EscrowError::InvalidPosition
        );
        cpi::increase_liquidity_v2(
            CpiContext::new_with_signer(
                base.raydium.to_account_info(),
                cpi::accounts::IncreaseLiquidityV2 {
                    nft_owner: base.authority.to_account_info(),
                    nft_account: a.nft_account.to_account_info(),
                    pool_state: base.pool.to_account_info(),
                    protocol_position: base.protocol_position.to_account_info(),
                    personal_position: position.to_account_info(),
                    tick_array_lower: base.lower_array.to_account_info(),
                    tick_array_upper: base.upper_array.to_account_info(),
                    token_account_0: account_0,
                    token_account_1: account_1,
                    token_vault_0: base.pool_0.to_account_info(),
                    token_vault_1: base.pool_1.to_account_info(),
                    token_program: base.token_program.to_account_info(),
                    token_program_2022: base.token_program_2022.to_account_info(),
                    vault_0_mint,
                    vault_1_mint,
                },
                signer,
            )
            .with_remaining_accounts(vec![base.bitmap.to_account_info()]),
            liquidity,
            limit_0,
            limit_1,
            None,
        )?;
    } else {
        require!(
            liquidity <= position.liquidity,
            EscrowError::InvalidPosition
        );
        decrease_position(
            base,
            position.to_account_info(),
            a.nft_account.to_account_info(),
            a.memo_program.to_account_info(),
            range.native_order,
            liquidity,
            (limit_a, limit_b),
            ctx.bumps.base.authority,
        )?;
    }
    let expected = if adding {
        position
            .liquidity
            .checked_add(liquidity)
            .ok_or(EscrowError::Arithmetic)?
    } else {
        position.liquidity - liquidity
    };
    a.personal_position.reload()?;
    require!(
        a.personal_position.liquidity == expected,
        EscrowError::InvalidPosition
    );
    update_reserves(base, before, adding, (limit_a, limit_b))
}

#[inline(never)]
fn decrease_position<'info>(
    base: &ClmmAccounts<'info>,
    position: AccountInfo<'info>,
    nft_account: AccountInfo<'info>,
    memo_program: AccountInfo<'info>,
    native_order: bool,
    liquidity: u128,
    limit: (u64, u64),
    authority_bump: u8,
) -> Result<()> {
    let (account_0, account_1) = ordered(
        native_order,
        base.reserve_a.to_account_info(),
        base.reserve_b.to_account_info(),
    );
    let (vault_0_mint, vault_1_mint) = ordered(
        native_order,
        base.mint_a.to_account_info(),
        base.mint_b.to_account_info(),
    );
    let (limit_0, limit_1) = ordered(native_order, limit.0, limit.1);
    let key = base.vault.key();
    let bump = [authority_bump];
    let seeds: &[&[u8]] = &[b"vault_authority", key.as_ref(), &bump];
    let signer = &[seeds][..];
    cpi::decrease_liquidity_v2(
        CpiContext::new_with_signer(
            base.raydium.to_account_info(),
            cpi::accounts::DecreaseLiquidityV2 {
                nft_owner: base.authority.to_account_info(),
                nft_account: nft_account,
                personal_position: position,
                pool_state: base.pool.to_account_info(),
                protocol_position: base.protocol_position.to_account_info(),
                token_vault_0: base.pool_0.to_account_info(),
                token_vault_1: base.pool_1.to_account_info(),
                tick_array_lower: base.lower_array.to_account_info(),
                tick_array_upper: base.upper_array.to_account_info(),
                recipient_token_account_0: account_0,
                recipient_token_account_1: account_1,
                token_program: base.token_program.to_account_info(),
                token_program_2022: base.token_program_2022.to_account_info(),
                memo_program: memo_program,
                vault_0_mint,
                vault_1_mint,
            },
            signer,
        )
        .with_remaining_accounts(vec![base.bitmap.to_account_info()]),
        liquidity,
        limit_0,
        limit_1,
    )
}

pub fn close(ctx: Context<CloseVaultPosition>) -> Result<()> {
    let a = ctx.accounts;
    require!(
        a.vault.position_open
            && a.nft_mint.decimals == 0
            && a.nft_mint.supply == 1
            && a.personal_position.liquidity == 0
            && a.personal_position.token_fees_owed_0 == 0
            && a.personal_position.token_fees_owed_1 == 0,
        EscrowError::InvalidPosition
    );
    validate_position(
        &a.clmm,
        &a.personal_position,
        a.personal_position.key(),
        &a.nft_account,
        a.nft_account.key(),
        a.authority.key(),
    )?;
    close_position(
        a.raydium.to_account_info(),
        cpi::accounts::ClosePosition {
            nft_owner: a.authority.to_account_info(),
            position_nft_mint: a.nft_mint.to_account_info(),
            position_nft_account: a.nft_account.to_account_info(),
            personal_position: a.personal_position.to_account_info(),
            system_program: a.system_program.to_account_info(),
            token_program: a.token_program.to_account_info(),
        },
        a.vault.key(),
        ctx.bumps.authority,
    )?;
    a.clmm.nft_mint = Pubkey::default();
    a.vault.position_open = false;
    Ok(())
}

#[inline(never)]
fn close_position<'info>(
    raydium: AccountInfo<'info>,
    accounts: cpi::accounts::ClosePosition<'info>,
    vault: Pubkey,
    authority_bump: u8,
) -> Result<()> {
    let bump = [authority_bump];
    let seeds: &[&[u8]] = &[b"vault_authority", vault.as_ref(), &bump];
    cpi::close_position(CpiContext::new_with_signer(raydium, accounts, &[seeds]))
}

pub fn rebalance(ctx: Context<RebalanceVaultPosition>, args: RebalanceArgs) -> Result<()> {
    validate_deadline(args.deadline)?;
    let a = ctx.accounts;
    let base = &mut a.base;
    let old = &mut a.old_position;
    require!(
        base.vault.position_open
            && a.old_nft_mint.decimals == 0
            && a.old_nft_mint.supply == 1
            && old.liquidity > 0
            && old.liquidity <= i128::MAX as u128
            && old.liquidity == args.old_liquidity
            && (old.tick_lower_index, old.tick_upper_index) != (args.lower, args.upper),
        EscrowError::InvalidPosition
    );
    validate_position(
        &base.clmm,
        old,
        old.key(),
        &a.old_nft_account,
        a.old_nft_account.key(),
        base.authority.key(),
    )?;
    let range = validate_range(
        base,
        &base.ticks(),
        old.tick_lower_index,
        old.tick_upper_index,
    )?;
    let new_position = NewPosition {
        ticks: TickAccounts {
            lower: a.new_lower_array.to_account_info(),
            upper: a.new_upper_array.to_account_info(),
            protocol: a.new_protocol_position.to_account_info(),
        },
        nft_mint: a.nft_mint.to_account_info(),
        nft_account: a.nft_account.to_account_info(),
        personal_position: a.personal_position.to_account_info(),
        metadata: a.metadata.to_account_info(),
        rent: a.rent.to_account_info(),
        system_program: a.system_program.to_account_info(),
        associated_token_program: a.associated_token_program.to_account_info(),
        metadata_program: a.metadata_program.to_account_info(),
    };
    validate_range(base, &new_position.ticks, args.lower, args.upper)?;
    let before = (base.reserve_a.amount, base.reserve_b.amount);
    let limit = (args.min_a, args.min_b);
    let bump = ctx.bumps.base.authority;
    // Raydium settles accrued LP fees while decreasing liquidity.
    decrease_position(
        base,
        old.to_account_info(),
        a.old_nft_account.to_account_info(),
        a.memo_program.to_account_info(),
        range.native_order,
        args.old_liquidity,
        limit,
        bump,
    )?;
    old.reload()?;
    require!(
        old.liquidity == 0 && old.token_fees_owed_0 == 0 && old.token_fees_owed_1 == 0,
        EscrowError::InvalidPosition
    );
    update_reserves(base, before, false, limit)?;

    close_position(
        base.raydium.to_account_info(),
        cpi::accounts::ClosePosition {
            nft_owner: base.authority.to_account_info(),
            position_nft_mint: a.old_nft_mint.to_account_info(),
            position_nft_account: a.old_nft_account.to_account_info(),
            personal_position: old.to_account_info(),
            system_program: a.system_program.to_account_info(),
            token_program: base.token_program.to_account_info(),
        },
        base.vault.key(),
        bump,
    )?;
    base.clmm.nft_mint = Pubkey::default();
    base.vault.position_open = false;
    open_position(
        base,
        new_position,
        args.lower,
        args.upper,
        args.liquidity,
        (args.max_a, args.max_b),
        bump,
        ctx.bumps.nft_mint,
    )
}
