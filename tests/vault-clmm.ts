import * as anchor from "@coral-xyz/anchor";
import { assert } from "chai";
import { PublicKey, Transaction } from "@solana/web3.js";
import { getAccount, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  ClmmInstrument, getPdaExBitmapAccount, getPdaObservationAccount, getPdaPoolId, getPdaPoolVaultId,
  getPdaTickArrayAddress, TickArrayUtil,
} from "@raydium-io/raydium-sdk-v2";
import { createTestPool } from "../scripts/lib/defi-fixture";
import { CLMM_DEVNET, loadAmmMarket } from "../shared/market";
import { loadPosition, positionMarket, quotePositionAdd, quotePositionIncrease, quotePositionRemove } from "../shared/positions";
import { ensureTestNetwork } from "../shared/rpc";
import { quoteSwap } from "../shared/swap";
import { buildCloseVaultClmm, buildVaultClmmPosition, configureVaultClmm } from "../shared/vault-clmm";
import { buildVaultSwap, configureVaultSwap } from "../shared/vault-swap";
import { buildVaultV2Transaction, loadVaultV2, vaultComputeBudget } from "../shared/vault-v2";

const runLocal = process.env.TRUSTPAY_VAULT_CLMM_CPI_LOCAL === "1";
(runLocal ? describe : describe.skip)("Week13 Vault CLMM CPI on cloned Raydium bytecode", function () {
  this.timeout(120_000);

  it("owns the NFT, manages liquidity and reopens a new range before in-kind redemption", async () => {
    const provider = anchor.AnchorProvider.env();
    const c = provider.connection;
    await ensureTestNetwork(c, "localnet");
    const p = anchor.workspace.Trustpay as anchor.Program;
    const wallet = provider.wallet as anchor.Wallet;
    const operator = wallet.publicKey;
    const fixture = await createTestPool(c, wallet.payer, true);
    const cpmmPool = new PublicKey(fixture.pool);
    const mintA = new PublicKey(fixture.mintA);
    const mintB = new PublicKey(fixture.mintB);
    const config = new PublicKey("CD4aJtX11cqTCAc83nxSPkkh5JW2yjD6uwHeovjqQ1qu");
    const pool = getPdaPoolId(CLMM_DEVNET, config, mintA, mintB).publicKey;
    await provider.sendAndConfirm(new Transaction().add(ClmmInstrument.createPoolInstruction(
      CLMM_DEVNET, pool, operator, config, getPdaObservationAccount(CLMM_DEVNET, pool).publicKey,
      mintA, getPdaPoolVaultId(CLMM_DEVNET, pool, mintA).publicKey, TOKEN_PROGRAM_ID,
      mintB, getPdaPoolVaultId(CLMM_DEVNET, pool, mintB).publicKey, TOKEN_PROGRAM_ID,
      getPdaExBitmapAccount(CLMM_DEVNET, pool).publicKey, new anchor.BN(2).pow(new anchor.BN(64)), undefined,
    )));

    async function getVault() { return (await loadVaultV2(c, p, operator, mintA, operator))!; }
    const run = async (kind: "initialize" | "deposit" | "withdraw", amount = 0n, limit = 0n, paired?: { mintB: PublicKey; minB: bigint }) =>
      provider.sendAndConfirm(await buildVaultV2Transaction(c, wallet, p.idl, "localnet", operator, mintA, kind, amount, limit, paired));
    await run("initialize");
    await run("deposit", 20_000_000n, 20_000_000n);
    await provider.sendAndConfirm(await configureVaultSwap(c, wallet, p.idl, "localnet", mintA, cpmmPool));
    const market = await loadAmmMarket(c, cpmmPool, "localnet");
    await provider.sendAndConfirm(await buildVaultSwap(c, wallet, p.idl, "localnet", mintA,
      await getVault(), quoteSwap(market, operator, mintA, 5_000_000n, 100)));
    await provider.sendAndConfirm(await configureVaultClmm(c, wallet, p.idl, "localnet", await getVault(), pool));

    const authority = (await getVault()).addresses.authority;
    const traces: string[] = [];
    async function execute(quote: ReturnType<typeof quotePositionAdd>, rent = 0n) {
      const work = await buildVaultClmmPosition(c, wallet, p.idl, "localnet", mintA, await getVault(), quote, rent);
      traces.push(await provider.sendAndConfirm(work.tx));
      return loadPosition(c, authority, work.nft, "localnet");
    }
    async function currentMarket() { return positionMarket(c, pool, "localnet"); }
    const initial = await getVault();
    const firstQuote = await quotePositionAdd(await currentMarket(), authority, "0.9", "1.1",
      1_000_000n, 1_000_000n, 50);
    const malformed = await buildVaultClmmPosition(c, wallet, p.idl, "localnet", mintA, initial, firstQuote, 400_000_000n);
    malformed.tx.instructions[malformed.tx.instructions.length - 1].data = p.coder.instruction.encode("openVaultPosition", {
      lower: firstQuote.tickLower + 1, upper: firstQuote.tickUpper, liquidity: new anchor.BN(firstQuote.liquidity.toString()),
      maxA: new anchor.BN(firstQuote.limitA.toString()), maxB: new anchor.BN(firstQuote.limitB.toString()),
      deadline: new anchor.BN(Math.floor(Date.now() / 1000) + 30),
    });
    try {
      await provider.sendAndConfirm(malformed.tx);
      assert.fail("A misaligned tick should fail");
    } catch (e) {
      assert.include(String(e), "InvalidPosition");
    }
    assert.isFalse((await getVault()).positionOpen);
    assert.strictEqual((await getVault()).assets, initial.assets);
    const opened = await execute(firstQuote, 400_000_000n);
    const nft = await getAccount(c, getAssociatedTokenAddressSync(opened.nftMint, authority, true));
    assert.isTrue(nft.owner.equals(authority));
    assert.strictEqual(nft.amount, 1n);
    assert.isTrue((await getVault()).positionOpen);
    assert.isTrue((await getVault()).assets < initial.assets && (await getVault()).assetsB < initial.assetsB);
    try {
      await run("withdraw", 1_000_000n, 0n, { mintB, minB: 0n });
      assert.fail("Shares should stay locked while a position is open");
    } catch (e) {
      assert.include(String(e), "PositionActive");
    }
    const added = await execute(quotePositionIncrease(await currentMarket(), opened, 1_000_000n, 1_000_000n, 50));
    assert.isTrue(added.state.liquidity.gt(opened.state.liquidity));
    // A separate wallet-side trade in the fixture earns fees for the Vault position.
    const active = await currentMarket();
    const starts = [active.state.tickCurrent, added.state.tickLower]
      .map(tick => TickArrayUtil.getTickArrayStartIndex(tick, active.state.tickSpacing));
    const tickArrays = [...new Set(starts)].map(start => getPdaTickArrayAddress(CLMM_DEVNET, pool, start).publicKey);
    await provider.sendAndConfirm(new Transaction().add(...vaultComputeBudget(400_000),
      ClmmInstrument.swapV2Instruction(
        CLMM_DEVNET, operator, pool, config, getAssociatedTokenAddressSync(mintA, operator),
        getAssociatedTokenAddressSync(mintB, operator), active.state.vaultA, active.state.vaultB,
        mintA, mintB, tickArrays, getPdaObservationAccount(CLMM_DEVNET, pool).publicKey,
        new anchor.BN(10_000), new anchor.BN(9_000), new anchor.BN(0), true,
        getPdaExBitmapAccount(CLMM_DEVNET, pool).publicKey,
      )));
    const preFees = await getVault();
    const collected = await execute(quotePositionRemove(await currentMarket(), added, 0n, 50));
    assert.isTrue(collected.state.liquidity.eq(added.state.liquidity));
    const postFees = await getVault();
    assert.isTrue(postFees.assets > preFees.assets);
    assert.strictEqual(postFees.assetsB, preFees.assetsB);
    const previous = await getVault();
    const decreased = await execute(quotePositionRemove(await currentMarket(), collected,
      BigInt(collected.state.liquidity.toString()) / 2n, 50));
    const after = await getVault();
    assert.isTrue(decreased.state.liquidity.lt(collected.state.liquidity));
    assert.isTrue(after.assets > previous.assets && after.assetsB > previous.assetsB);

    const exit = async (position: typeof opened) => {
      await execute(quotePositionRemove(await currentMarket(), position, BigInt(position.state.liquidity.toString()), 50));
      traces.push(await provider.sendAndConfirm(await buildCloseVaultClmm(c, wallet, p.idl, "localnet", await getVault())));
      assert.isNull(await c.getAccountInfo(position.address));
      assert.isFalse((await getVault()).positionOpen);
    };
    await exit(decreased);
    const rebalanced = await execute(quotePositionAdd(await currentMarket(), authority, "0.8", "1.2",
      1_000_000n, 1_000_000n, 50));
    assert.isFalse(rebalanced.nftMint.equals(opened.nftMint));
    assert.notEqual(rebalanced.state.tickLower, opened.state.tickLower);
    assert.notEqual(rebalanced.state.tickUpper, opened.state.tickUpper);
    await exit(rebalanced);
    const liquid = await getVault();
    await run("withdraw", liquid.supply, liquid.assets, { mintB, minB: liquid.assetsB });
    assert.strictEqual((await getVault()).supply, 0n);
    assert.strictEqual((await getVault()).assetsB, 0n);
    for (const signature of traces) {
      const tx = await c.getParsedTransaction(signature, "confirmed");
      const groups = tx?.meta?.innerInstructions ?? [];
      assert.isTrue(groups.some(g => tx!.transaction.message.instructions[g.index].programId.equals(p.programId) &&
        g.instructions.some(ix => ix.programId.equals(CLMM_DEVNET))));
      assert.isFalse(tx!.transaction.message.instructions.some(ix => ix.programId.equals(CLMM_DEVNET)));
    }
  });
});
