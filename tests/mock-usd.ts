import { strict as assert } from "node:assert";
import * as anchor from "@coral-xyz/anchor";
import { createAccount, createMint, getAccount, mintTo, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { ensureTestNetwork } from "../shared/rpc";
import { WEEK13 } from "../shared/week13-config";

describe("Mock USD payment instructions", function () {
  this.timeout(45_000);
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;
  const p = anchor.workspace.Trustpay as anchor.Program;
  const client = (provider.wallet as anchor.Wallet).payer;
  const worker = Keypair.generate();
  const stranger = Keypair.generate();
  const mockMint = new PublicKey(WEEK13.stableMint);
  const testMintAuthority = Keypair.fromSeed(Buffer.alloc(32, 42));
  let mockSource: PublicKey, mockDestination: PublicKey, otherMint: PublicKey, otherSource: PublicKey;
  let idCounter = BigInt(Date.now()) * 1_000n;
  const amount = 1_000_000n;
  const balance = async (key: PublicKey) => (await getAccount(connection, key)).amount;
  const state = async (order: PublicKey) => Object.keys((await (p.account as any).order.fetch(order)).status)[0];

  before(async () => {
    await ensureTestNetwork(connection, "localnet");
    mockSource = await createAccount(connection, client, mockMint, client.publicKey, Keypair.generate());
    mockDestination = await createAccount(connection, client, mockMint, worker.publicKey, Keypair.generate());
    await mintTo(connection, client, mockMint, mockSource, testMintAuthority, amount * 10n);
    otherMint = await createMint(connection, client, client.publicKey, null, 6);
    otherSource = await createAccount(connection, client, otherMint, client.publicKey, Keypair.generate());
    await mintTo(connection, client, otherMint, otherSource, client, amount * 10n);
  });

  function orderAccounts(mint: PublicKey, source: PublicKey, freelancer = worker.publicKey) {
    const id = new anchor.BN((++idCounter).toString());
    const [order] = PublicKey.findProgramAddressSync([Buffer.from("order"),
      client.publicKey.toBuffer(), id.toArrayLike(Buffer, "le", 8)], p.programId);
    const [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault"), order.toBuffer()], p.programId);
    return { id, accounts: { client: client.publicKey, freelancer, mint, order, vault, source,
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId } };
  }

  type OrderAccounts = ReturnType<typeof orderAccounts>;
  const create = (draft: OrderAccounts, method = "createMockUsdPayment") =>
    p.methods[method](draft.id, new anchor.BN(amount.toString()), "Mock USD test")
      .accountsStrict(draft.accounts).rpc();
  const change = (method: string, order: PublicKey, actor = worker) =>
    p.methods[method]().accountsStrict({ freelancer: actor.publicKey, order }).signers([actor]).rpc();
  const settle = (method: string, draft: OrderAccounts, destination: PublicKey, actor = client, mint = draft.accounts.mint) =>
    p.methods[method]().accountsStrict({ client: actor.publicKey, order: draft.accounts.order,
      mint, vault: draft.accounts.vault, destination, tokenProgram: TOKEN_PROGRAM_ID })
      .signers(actor === client ? [] : [actor]).rpc();

  it("funds, enforces both roles, releases once and supports old Mock USD orders", async () => {
    const draft = orderAccounts(mockMint, mockSource);
    const { order, vault } = draft.accounts;
    const source = await balance(mockSource), recipient = await balance(mockDestination);
    await create(draft);
    assert.equal(await balance(mockSource), source - amount);
    assert.equal(await balance(vault), amount);
    await assert.rejects(change("submitMockUsdWork", order, stranger), /ConstraintHasOne/);
    await assert.rejects(change("allowMockUsdCancel", order, stranger), /ConstraintHasOne/);
    await assert.rejects(settle("releaseMockUsdPayment", draft, mockDestination), /InvalidStatus/);
    await change("submitMockUsdWork", order);
    await assert.rejects(settle("releaseMockUsdPayment", draft, mockDestination, worker), /ConstraintHasOne/);
    await assert.rejects(settle("releaseMockUsdPayment", draft, mockSource), /InvalidRecipient/);
    await assert.rejects(settle("releaseMockUsdPayment", draft, otherSource), /ConstraintTokenMint/);
    await assert.rejects(settle("releaseMockUsdPayment", draft, otherSource, client, otherMint), /ConstraintHasOne/);
    await settle("releaseMockUsdPayment", draft, mockDestination);
    assert.equal(await state(order), "paid");
    assert.equal(await balance(vault), 0n);
    assert.equal(await balance(mockDestination), recipient + amount);
    await assert.rejects(settle("releaseMockUsdPayment", draft, mockDestination), /InvalidStatus/);

    const old = orderAccounts(mockMint, mockSource);
    await create(old, "createOrder");
    await change("submitMockUsdWork", old.accounts.order);
    await settle("releaseMockUsdPayment", old, mockDestination);
    assert.equal(await state(old.accounts.order), "paid");
  });

  it("refunds once after worker consent and returns the exact Mock USD amount", async () => {
    const draft = orderAccounts(mockMint, mockSource);
    const { order, vault } = draft.accounts;
    const source = await balance(mockSource);
    await create(draft);
    await assert.rejects(settle("refundMockUsdPayment", draft, mockSource), /InvalidStatus/);
    await change("allowMockUsdCancel", order);
    assert.equal(await state(order), "cancelApproved");
    await assert.rejects(settle("refundMockUsdPayment", draft, mockSource, worker), /ConstraintHasOne/);
    await assert.rejects(settle("refundMockUsdPayment", draft, mockDestination), /InvalidRecipient/);
    await settle("refundMockUsdPayment", draft, mockSource);
    assert.equal(await balance(mockSource), source);
    assert.equal(await balance(vault), 0n);
    assert.equal(await state(order), "refunded");
    await assert.rejects(settle("refundMockUsdPayment", draft, mockSource), /InvalidStatus/);
  });

  it("rejects a substitute SPL mint at every dedicated entry point", async () => {
    const draft = orderAccounts(otherMint, otherSource);
    const { order, vault } = draft.accounts;
    const before = await balance(otherSource);
    await assert.rejects(create(draft), /InvalidMockUsdMint/);
    assert.equal(await connection.getAccountInfo(order), null);
    assert.equal(await connection.getAccountInfo(vault), null);
    assert.equal(await balance(otherSource), before);
    await create(draft, "createOrder");
    await assert.rejects(change("submitMockUsdWork", order), /InvalidMockUsdMint/);
    await assert.rejects(change("allowMockUsdCancel", order), /InvalidMockUsdMint/);
    await change("allowCancel", order);
    await assert.rejects(settle("refundMockUsdPayment", draft, otherSource), /InvalidMockUsdMint/);
    await assert.rejects(settle("releaseMockUsdPayment", draft, otherSource), /InvalidMockUsdMint/);
    assert.equal(await balance(vault), amount);
    await settle("refund", draft, otherSource);
    assert.equal(await balance(otherSource), before);
  });
});
