use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

pub mod liquidity;
pub use liquidity::*;
pub mod vault_v2;
pub(crate) use vault_v2::{
    __client_accounts_fund_vault_v2, __client_accounts_initialize_vault_v2,
    __client_accounts_vault_v2_transfer,
};
pub use vault_v2::{FundVaultV2, InitializeVaultV2, VaultV2Transfer};

declare_id!("ojfaRp5p9b8ZyK5VH5VQQQYxTWy8hi3QTorcTHtN19A");

pub mod vault_swap;
pub(crate) use vault_swap::{
    __client_accounts_configure_vault_swap, __client_accounts_swap_vault,
    __client_accounts_withdraw_vault_pair,
};
pub use vault_swap::{ConfigureVaultSwap, SwapVault, WithdrawVaultPair};

pub mod vault_clmm;

pub const MOCK_USD_MINT: Pubkey =
    anchor_lang::solana_program::pubkey!("5LEMrHKh1Z8a6qsj1BNYNzBpjq1PeVaDVxW1kMHGqnRY");
pub(crate) use vault_clmm::{
    __client_accounts_close_vault_position, __client_accounts_configure_vault_clmm,
    __client_accounts_open_vault_position, __client_accounts_rebalance_vault_position,
    __client_accounts_update_vault_position,
};
pub use vault_clmm::{
    CloseVaultPosition, ConfigureVaultClmm, OpenVaultPosition, RebalanceArgs,
    RebalanceVaultPosition, UpdateVaultPosition,
};

#[program]
pub mod trustpay {
    use super::*;
    pub fn initialize_liquidity_vault(ctx: Context<InitializeLiquidityVault>) -> Result<()> {
        liquidity::initialize(ctx)
    }
    pub fn deposit_liquidity(ctx: Context<LiquidityTransfer>, amount: u64) -> Result<()> {
        liquidity::deposit(ctx, amount)
    }
    pub fn withdraw_liquidity(ctx: Context<LiquidityTransfer>, amount: u64) -> Result<()> {
        liquidity::withdraw(ctx, amount)
    }
    pub fn initialize_vault_v2(ctx: Context<InitializeVaultV2>) -> Result<()> {
        vault_v2::initialize(ctx)
    }
    pub fn deposit_vault_v2(
        ctx: Context<VaultV2Transfer>,
        amount: u64,
        min_shares: u64,
    ) -> Result<()> {
        vault_v2::deposit(ctx, amount, min_shares)
    }
    pub fn withdraw_vault_v2(
        ctx: Context<VaultV2Transfer>,
        shares: u64,
        min_assets: u64,
    ) -> Result<()> {
        vault_v2::withdraw(ctx, shares, min_assets)
    }
    pub fn fund_vault_v2(ctx: Context<FundVaultV2>, amount: u64) -> Result<()> {
        vault_v2::fund(ctx, amount)
    }
    pub fn configure_vault_swap(ctx: Context<ConfigureVaultSwap>) -> Result<()> {
        vault_swap::configure(ctx)
    }
    pub fn swap_vault(
        ctx: Context<SwapVault>,
        a_to_b: bool,
        amount: u64,
        minimum: u64,
        slippage_bps: u16,
        deadline: i64,
    ) -> Result<()> {
        vault_swap::swap(ctx, a_to_b, amount, minimum, slippage_bps, deadline)
    }
    pub fn withdraw_vault_pair(
        ctx: Context<WithdrawVaultPair>,
        shares: u64,
        min_a: u64,
        min_b: u64,
    ) -> Result<()> {
        vault_swap::withdraw_pair(ctx, shares, min_a, min_b)
    }
    pub fn configure_vault_clmm(ctx: Context<ConfigureVaultClmm>) -> Result<()> {
        vault_clmm::configure(ctx)
    }
    pub fn open_vault_position(
        ctx: Context<OpenVaultPosition>,
        lower: i32,
        upper: i32,
        liquidity: u128,
        max_a: u64,
        max_b: u64,
        deadline: i64,
    ) -> Result<()> {
        vault_clmm::open(ctx, lower, upper, liquidity, max_a, max_b, deadline)
    }
    pub fn update_vault_position(
        ctx: Context<UpdateVaultPosition>,
        adding: bool,
        liquidity: u128,
        limit_a: u64,
        limit_b: u64,
        deadline: i64,
    ) -> Result<()> {
        vault_clmm::update(ctx, adding, liquidity, limit_a, limit_b, deadline)
    }
    pub fn rebalance(ctx: Context<RebalanceVaultPosition>, args: RebalanceArgs) -> Result<()> {
        vault_clmm::rebalance(ctx, args)
    }
    pub fn close_vault_position(ctx: Context<CloseVaultPosition>) -> Result<()> {
        vault_clmm::close(ctx)
    }
    pub fn create_order(
        ctx: Context<CreateOrder>,
        id: u64,
        amount: u64,
        title: String,
    ) -> Result<()> {
        create_escrow(ctx.accounts, ctx.bumps.order, id, amount, title)
    }
    pub fn create_mock_usd_payment(
        ctx: Context<CreateOrder>,
        id: u64,
        amount: u64,
        title: String,
    ) -> Result<()> {
        check_mock_usd(ctx.accounts.mint.key())?;
        create_escrow(ctx.accounts, ctx.bumps.order, id, amount, title)
    }
    pub fn submit_work(ctx: Context<FreelancerAction>) -> Result<()> {
        advance_escrow(&mut ctx.accounts.order, Status::Submitted)
    }
    pub fn allow_cancel(ctx: Context<FreelancerAction>) -> Result<()> {
        advance_escrow(&mut ctx.accounts.order, Status::CancelApproved)
    }
    pub fn submit_mock_usd_work(ctx: Context<FreelancerAction>) -> Result<()> {
        check_mock_usd(ctx.accounts.order.mint)?;
        advance_escrow(&mut ctx.accounts.order, Status::Submitted)
    }
    pub fn allow_mock_usd_cancel(ctx: Context<FreelancerAction>) -> Result<()> {
        check_mock_usd(ctx.accounts.order.mint)?;
        advance_escrow(&mut ctx.accounts.order, Status::CancelApproved)
    }
    pub fn release(ctx: Context<Settle>) -> Result<()> {
        settle_escrow(ctx.accounts, Status::Paid)
    }
    pub fn refund(ctx: Context<Settle>) -> Result<()> {
        settle_escrow(ctx.accounts, Status::Refunded)
    }
    pub fn release_mock_usd_payment(ctx: Context<Settle>) -> Result<()> {
        check_mock_usd(ctx.accounts.mint.key())?;
        settle_escrow(ctx.accounts, Status::Paid)
    }
    pub fn refund_mock_usd_payment(ctx: Context<Settle>) -> Result<()> {
        check_mock_usd(ctx.accounts.mint.key())?;
        settle_escrow(ctx.accounts, Status::Refunded)
    }
}
fn check_mock_usd(mint: Pubkey) -> Result<()> {
    require_keys_eq!(mint, MOCK_USD_MINT, EscrowError::InvalidMockUsdMint);
    Ok(())
}
fn create_escrow(a: &mut CreateOrder, bump: u8, id: u64, amount: u64, title: String) -> Result<()> {
    require!(amount > 0, EscrowError::InvalidAmount);
    require!(
        !title.trim().is_empty() && title.as_bytes().len() <= 120,
        EscrowError::InvalidTitle
    );
    require_keys_neq!(
        a.client.key(),
        a.freelancer.key(),
        EscrowError::InvalidParty
    );
    require_keys_neq!(
        a.freelancer.key(),
        Pubkey::default(),
        EscrowError::InvalidParty
    );
    let order = &mut a.order;
    order.client = a.client.key();
    order.freelancer = a.freelancer.key();
    order.mint = a.mint.key();
    order.id = id;
    order.amount = amount;
    order.status = Status::Funded;
    order.bump = bump;
    order.title = title;
    token::transfer_checked(
        CpiContext::new(
            a.token_program.to_account_info(),
            TransferChecked {
                from: a.source.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.vault.to_account_info(),
                authority: a.client.to_account_info(),
            },
        ),
        amount,
        a.mint.decimals,
    )?;
    Ok(())
}

fn advance_escrow(order: &mut Order, next: Status) -> Result<()> {
    require!(order.status == Status::Funded, EscrowError::InvalidStatus);
    order.status = next;
    Ok(())
}

fn settle_escrow(a: &mut Settle, next: Status) -> Result<()> {
    let order = &mut a.order;
    let (required, recipient) = if next == Status::Paid {
        (Status::Submitted, order.freelancer)
    } else {
        (Status::CancelApproved, order.client)
    };
    require!(order.status == required, EscrowError::InvalidStatus);
    require_keys_eq!(
        a.destination.owner,
        recipient,
        EscrowError::InvalidRecipient
    );
    let id = order.id.to_le_bytes();
    let bump = [order.bump];
    let seeds: &[&[u8]] = &[b"order", order.client.as_ref(), &id, &bump];
    token::transfer_checked(
        CpiContext::new_with_signer(
            a.token_program.to_account_info(),
            TransferChecked {
                from: a.vault.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.destination.to_account_info(),
                authority: order.to_account_info(),
            },
            &[seeds],
        ),
        order.amount,
        a.mint.decimals,
    )?;
    order.status = next;
    Ok(())
}

#[derive(Accounts)]
#[instruction(id: u64)]
pub struct CreateOrder<'info> {
    #[account(mut)]
    pub client: Signer<'info>,
    /// CHECK: only the public identity is stored; no data is read.
    pub freelancer: UncheckedAccount<'info>,
    pub mint: Account<'info, Mint>,
    #[account(init, payer = client, space = 8 + Order::INIT_SPACE, seeds = [b"order", client.key().as_ref(), &id.to_le_bytes()], bump)]
    pub order: Account<'info, Order>,
    #[account(init, payer = client, seeds = [b"vault", order.key().as_ref()], bump, token::mint = mint, token::authority = order)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint, token::authority = client)]
    pub source: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}
#[derive(Accounts)]
pub struct FreelancerAction<'info> {
    pub freelancer: Signer<'info>,
    #[account(mut, has_one = freelancer, seeds = [b"order", order.client.as_ref(), &order.id.to_le_bytes()], bump = order.bump)]
    pub order: Account<'info, Order>,
}
#[derive(Accounts)]
pub struct Settle<'info> {
    pub client: Signer<'info>,
    #[account(mut, has_one = client, has_one = mint, seeds = [b"order", order.client.as_ref(), &order.id.to_le_bytes()], bump = order.bump)]
    pub order: Account<'info, Order>,
    pub mint: Account<'info, Mint>,
    #[account(mut, seeds = [b"vault", order.key().as_ref()], bump, token::mint = mint, token::authority = order)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint)]
    pub destination: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}
#[account]
#[derive(InitSpace)]
pub struct Order {
    pub client: Pubkey,
    pub freelancer: Pubkey,
    pub mint: Pubkey,
    pub id: u64,
    pub amount: u64,
    pub status: Status,
    pub bump: u8,
    #[max_len(120)]
    pub title: String,
}
#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Eq, InitSpace)]
pub enum Status {
    Funded,
    Submitted,
    CancelApproved,
    Paid,
    Refunded,
}
#[error_code]
pub enum EscrowError {
    #[msg("Amount must be greater than zero")]
    InvalidAmount,
    #[msg("Title must contain 1–120 UTF-8 bytes")]
    InvalidTitle,
    #[msg("Client and freelancer must be distinct valid identities")]
    InvalidParty,
    #[msg("Operation is not permitted in the current order status")]
    InvalidStatus,
    #[msg("Incorrect token recipient")]
    InvalidRecipient,
    #[msg("Сумма депозита/вывода должна быть больше нуля")]
    InvalidVaultAmount,
    #[msg("Недостаточно свободных токенов для депозита")]
    InsufficientDepositTokens,
    #[msg("Недостаточно собственных share-токенов для вывода")]
    InsufficientShares,
    #[msg("В Liquidity Vault недостаточно токенов")]
    InsufficientReserve,
    #[msg("Переполнение или некорректная арифметика Vault")]
    MathOverflow,
    #[msg("Резерв Vault не покрывает выпущенные shares")]
    InvalidVaultBacking,
    #[msg("Invalid reserve or share supply")]
    InvalidShareState,
    #[msg("Amount or output is zero")]
    ZeroAmount,
    #[msg("Output is below the approved minimum")]
    BelowMinimum,
    #[msg("Reserve is below the recorded balance")]
    InvalidBacking,
    #[msg("Arithmetic overflow")]
    Arithmetic,
    #[msg("Incorrect UserCard owner or vault")]
    InvalidCard,
    #[msg("Insufficient assets or shares")]
    InsufficientAssets,
    #[msg("Use an in-kind withdrawal while the vault holds token B")]
    UsePairWithdrawal,
    #[msg("Invalid Raydium pool, mint pair or pool account")]
    InvalidStrategyPool,
    #[msg("Invalid or expired strategy deadline")]
    InvalidStrategyDeadline,
    #[msg("Invalid swap amount, minimum or slippage")]
    InvalidSwapLimit,
    #[msg("Unexpected change in strategy reserves")]
    InvalidStrategyDelta,
    #[msg("Close the Vault CLMM position before issuing or redeeming shares")]
    PositionActive,
    #[msg("Vault already has an active CLMM position")]
    PositionAlreadyOpen,
    #[msg("Invalid CLMM position, NFT or tick range")]
    InvalidPosition,
    #[msg("This instruction requires the configured Devnet Mock USD mint")]
    InvalidMockUsdMint,
}
