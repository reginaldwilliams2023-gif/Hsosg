import crypto from 'node:crypto';
import { Router } from 'express';
import { asyncRoute } from '../async-route.js';
import { config } from '../config.js';
import { pool, withTransaction } from '../db.js';
import {
  getRequestActorId,
  requireAdmin,
  requireApprovedVendor,
  requireCsrf
} from '../middleware.js';

const router = Router();
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function ensureVendorWallet(vendorId) {
  await pool.query(
    `INSERT INTO vendor_wallet_accounts (vendor_id)
     VALUES ($1) ON CONFLICT (vendor_id) DO NOTHING`,
    [vendorId]
  );
}

async function logAudit(client, vendorId, actorId, action, reference, metadata = {}, request = null) {
  await client.query(
    `INSERT INTO vendor_wallet_audit_logs
       (vendor_id, actor_id, action, reference, ip_address, user_agent, metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [vendorId, actorId, action, reference,
     request?.ip || null, request?.get?.('user-agent') || null,
     JSON.stringify(metadata)]
  );
}

function safeMoney(value) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : 0;
}

router.get('/', requireApprovedVendor, asyncRoute(async (request, response) => {
  const vendorId = getRequestActorId(request);
  await ensureVendorWallet(vendorId);
  const [wallet, transactions, withdrawals, bankAccounts] = await Promise.all([
    pool.query(
      `SELECT available_ngn AS "available", pending_ngn AS "pending",
              withdrawn_ngn AS "withdrawn", total_earned_ngn AS "totalEarned",
              currency, updated_at AS "updatedAt"
       FROM vendor_wallet_accounts WHERE vendor_id = $1`,
      [vendorId]
    ),
    pool.query(
      `SELECT id, type, direction, status, amount_ngn AS "amount",
              order_id AS "orderId", campaign_id AS "campaignId",
              reference, description, created_at AS "createdAt", completed_at AS "completedAt"
       FROM vendor_wallet_transactions
       WHERE vendor_id = $1 ORDER BY created_at DESC LIMIT 100`,
      [vendorId]
    ),
    pool.query(
      `SELECT id, amount_ngn AS "amount", fee_ngn AS "fee", status,
              paystack_reference AS "providerReference", failure_reason AS "failureReason",
              requested_at AS "requestedAt", processed_at AS "processedAt",
              completed_at AS "completedAt"
       FROM vendor_withdrawals WHERE vendor_id = $1
       ORDER BY requested_at DESC LIMIT 50`,
      [vendorId]
    ),
    pool.query(
      `SELECT id, bank_name AS "bankName", bank_code AS "bankCode",
              account_name AS "accountName", account_number_last4 AS "accountLast4",
              paystack_recipient_code AS "recipientCode", verified,
              is_default AS "isDefault", verified_at AS "verifiedAt"
       FROM vendor_bank_accounts WHERE vendor_id = $1
       ORDER BY is_default DESC, created_at DESC`,
      [vendorId]
    )
  ]);
  const summary = await pool.query(
    `SELECT
       COALESCE(SUM(amount_ngn) FILTER (WHERE type IN ('sale_pending','sale_settlement') AND status='completed'),0) AS "completedSales",
       COALESCE(SUM(amount_ngn) FILTER (WHERE type='campaign_funding' AND status='completed'),0) AS "campaignSpend",
       COALESCE(SUM(amount_ngn) FILTER (WHERE type='sale_refund' AND status='completed'),0) AS "refunds",
       COALESCE(SUM(amount_ngn) FILTER (WHERE type='withdrawal' AND status='completed'),0) AS "withdrawals"
     FROM vendor_wallet_transactions WHERE vendor_id=$1`,
    [vendorId]
  );
  response.json({
    wallet: wallet.rows[0],
    summary: summary.rows[0],
    transactions: transactions.rows,
    withdrawals: withdrawals.rows,
    bankAccounts: bankAccounts.rows,
    paystackEnabled: Boolean(config.paystackSecretKey)
  });
}));

router.post('/banks/resolve', requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  if (!config.paystackSecretKey) {
    response.status(503).json({ error: 'Paystack bank verification is not configured.' });
    return;
  }
  const accountNumber = typeof request.body?.accountNumber === 'string'
    ? request.body.accountNumber.replace(/\D/g, '').slice(0, 10)
    : '';
  const bankCode = typeof request.body?.bankCode === 'string'
    ? request.body.bankCode.trim().slice(0, 20)
    : '';
  if (!/^\d{10}$/.test(accountNumber) || !/^\d+$/.test(bankCode)) {
    response.status(400).json({ error: 'Enter a valid 10-digit account number and bank code.' });
    return;
  }
  const result = await fetch(
    `https://api.paystack.co/bank/resolve?account_number=${accountNumber}&bank_code=${bankCode}`,
    { headers: { Authorization: `Bearer ${config.paystackSecretKey}` } }
  );
  const payload = await result.json();
  if (!result.ok || !payload.status || !payload.data) {
    response.status(422).json({ error: payload.message || 'The bank account could not be verified.' });
    return;
  }
  response.json({
    accountName: payload.data.account_name,
    accountNumberLast4: accountNumber.slice(-4)
  });
}));

router.post('/banks', requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  if (!config.paystackSecretKey) {
    response.status(503).json({ error: 'Paystack payouts are not configured.' });
    return;
  }
  const vendorId = getRequestActorId(request);
  const accountNumber = typeof request.body?.accountNumber === 'string'
    ? request.body.accountNumber.replace(/\D/g, '').slice(0, 10)
    : '';
  const bankCode = typeof request.body?.bankCode === 'string' ? request.body.bankCode.trim().slice(0, 20) : '';
  const bankName = typeof request.body?.bankName === 'string' ? request.body.bankName.trim().slice(0, 120) : '';
  if (!/^\d{10}$/.test(accountNumber) || !/^\d+$/.test(bankCode) || bankName.length < 2) {
    response.status(400).json({ error: 'Enter a valid bank name, bank code, and 10-digit account number.' });
    return;
  }
  const resolved = await fetch(
    `https://api.paystack.co/bank/resolve?account_number=${accountNumber}&bank_code=${bankCode}`,
    { headers: { Authorization: `Bearer ${config.paystackSecretKey}` } }
  );
  const resolvedPayload = await resolved.json();
  if (!resolved.ok || !resolvedPayload.status) {
    response.status(422).json({ error: resolvedPayload.message || 'The bank account could not be verified.' });
    return;
  }
  const accountName = resolvedPayload.data.account_name;
  const recipient = await fetch('https://api.paystack.co/transferrecipient', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.paystackSecretKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'nuban',
      name: accountName,
      account_number: accountNumber,
      bank_code: bankCode,
      currency: 'NGN'
    })
  });
  const recipientPayload = await recipient.json();
  if (!recipient.ok || !recipientPayload.status) {
    response.status(502).json({ error: 'Paystack could not create a transfer recipient.' });
    return;
  }
  const result = await withTransaction(async (client) => {
    await client.query(
      'UPDATE vendor_bank_accounts SET is_default = FALSE WHERE vendor_id = $1',
      [vendorId]
    );
    const inserted = await client.query(
      `INSERT INTO vendor_bank_accounts
         (vendor_id, bank_name, bank_code, account_name, account_number_encrypted,
          account_number_last4, paystack_recipient_code, verified, is_default, verified_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE,TRUE,NOW())
       RETURNING id, bank_name AS "bankName", account_name AS "accountName",
                 account_number_last4 AS "accountLast4", verified, is_default AS "isDefault"`,
      [vendorId, bankName, bankCode, accountName, `paystack:${recipientPayload.data.recipient_code}`,
       accountNumber.slice(-4), recipientPayload.data.recipient_code]
    );
    await logAudit(client, vendorId, vendorId, 'bank_account_verified',
      inserted.rows[0].id, { bankCode, accountLast4: accountNumber.slice(-4) });
    return inserted.rows[0];
  });
  response.status(201).json({ bankAccount: result });
}));

router.post('/withdrawals', requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  if (!config.paystackSecretKey) {
    response.status(503).json({ error: 'Paystack withdrawals are not configured.' });
    return;
  }
  const vendorId = getRequestActorId(request);
  const amount = Number(request.body?.amount);
  const fee = 0;
  if (!Number.isFinite(amount) || amount < 100 || amount > 10000000) {
    response.status(400).json({ error: 'Enter a withdrawal amount from ₦100 to ₦10,000,000.' });
    return;
  }
  const bankId = typeof request.body?.bankAccountId === 'string' ? request.body.bankAccountId : '';
  if (!uuidPattern.test(bankId)) {
    response.status(400).json({ error: 'Choose a verified bank account.' });
    return;
  }
  const withdrawal = await withTransaction(async (client) => {
    const bank = await client.query(
      `SELECT id, paystack_recipient_code FROM vendor_bank_accounts
       WHERE id=$1 AND vendor_id=$2 AND verified=TRUE FOR UPDATE`,
      [bankId, vendorId]
    );
    if (!bank.rowCount) return { status: 404, error: 'Verified bank account was not found.' };
    const account = await client.query(
      `SELECT available_ngn FROM vendor_wallet_accounts
       WHERE vendor_id=$1 FOR UPDATE`,
      [vendorId]
    );
    if (!account.rowCount || Number(account.rows[0].available_ngn) < amount + fee) {
      return { status: 402, error: 'Insufficient available wallet balance.' };
    }
    const transferReference = `VWD-${crypto.randomUUID()}`;
    const transfer = await fetch('https://api.paystack.co/transfer', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.paystackSecretKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'balance',
        amount: Math.round((amount + fee) * 100),
        recipient: bank.rows[0].paystack_recipient_code,
        reason: `Velmora vendor withdrawal ${transferReference}`,
        reference: transferReference,
        currency: 'NGN'
      })
    });
    const payload = await transfer.json();
    if (!transfer.ok || !payload.status) {
      return { status: 502, error: payload.message || 'Paystack could not start the withdrawal.' };
    }
    const updated = await client.query(
      `UPDATE vendor_wallet_accounts
       SET available_ngn=available_ngn-$2, withdrawn_ngn=withdrawn_ngn+$2, updated_at=NOW()
       WHERE vendor_id=$1 RETURNING available_ngn`,
      [vendorId, amount]
    );
    const created = await client.query(
      `INSERT INTO vendor_withdrawals
         (vendor_id, bank_account_id, amount_ngn, fee_ngn, status,
          paystack_transfer_code, paystack_reference, processed_at)
       VALUES ($1,$2,$3,$4,'processing',$5,$6,NOW())
       RETURNING id, amount_ngn AS "amount", status, paystack_reference AS "providerReference"`,
      [vendorId, bankId, amount, fee,
       payload.data.transfer_code, payload.data.reference || transferReference]
    );
    await client.query(
      `INSERT INTO vendor_wallet_transactions
         (vendor_id, direction, type, status, amount_ngn, withdrawal_id,
          reference, description, metadata, completed_at)
       VALUES ($1,'debit','withdrawal','completed',$2,$3,$4,'Vendor withdrawal', '{}'::jsonb,NOW())`,
      [vendorId, amount, created.rows[0].id, transferReference]
    );
    await client.query(
      `INSERT INTO vendor_ledger_entries
         (vendor_id, account_code, debit_ngn, credit_ngn, reference,
          description)
       VALUES ($1,'vendor_available',$2,0,$3,'Withdrawal debit'),
              ($1,'vendor_withdrawals_pending',0,$2,$3,'Withdrawal clearing credit')`,
      [vendorId, amount, transferReference]
    );
    await logAudit(client, vendorId, vendorId, 'withdrawal_requested',
      created.rows[0].id, { amount, bankAccountId: bankId });
    return { withdrawal: created.rows[0], balanceAfter: updated.rows[0].available_ngn };
  });
  if (withdrawal.error) {
    response.status(withdrawal.status).json({ error: withdrawal.error });
    return;
  }
  response.status(201).json(withdrawal);
}));

router.post('/campaigns/:campaignId/fund', requireCsrf, requireApprovedVendor, asyncRoute(async (request, response) => {
  const vendorId = getRequestActorId(request);
  const campaignId = request.params.campaignId;
  if (!uuidPattern.test(campaignId)) {
    response.status(400).json({ error: 'Campaign ID is invalid.' });
    return;
  }
  const amount = Number(request.body?.amount);
  if (!Number.isFinite(amount) || amount < 100 || amount > 10000000) {
    response.status(400).json({ error: 'Enter a campaign funding amount from ₦100 to ₦10,000,000.' });
    return;
  }
  const result = await withTransaction(async (client) => {
    const campaign = await client.query(
      'SELECT id, budget_ngn FROM advertising_campaigns WHERE id=$1 AND vendor_id=$2 FOR UPDATE',
      [campaignId, vendorId]
    );
    if (!campaign.rowCount) return { status: 404, error: 'Campaign was not found.' };
    const account = await client.query(
      'SELECT available_ngn FROM vendor_wallet_accounts WHERE vendor_id=$1 FOR UPDATE',
      [vendorId]
    );
    if (Number(account.rows[0]?.available_ngn || 0) < amount) {
      return { status: 402, error: 'Insufficient available wallet balance.' };
    }
    const reference = `CAM-${campaignId}-${crypto.randomUUID()}`;
    const updated = await client.query(
      `UPDATE vendor_wallet_accounts
       SET available_ngn=available_ngn-$2, updated_at=NOW()
       WHERE vendor_id=$1 RETURNING available_ngn`,
      [vendorId, amount]
    );
    const tx = await client.query(
      `INSERT INTO vendor_wallet_transactions
         (vendor_id, type, direction, status, amount_ngn, campaign_id,
          reference, description, metadata, completed_at)
       VALUES ($1,'campaign_funding','debit','completed',$2,$3,$4,
               'Advertising campaign wallet funding','{}'::jsonb,NOW())
       RETURNING id`,
      [vendorId, amount, campaignId, reference]
    );
    await client.query(
      `INSERT INTO vendor_ledger_entries
         (vendor_id, account_code, debit_ngn, credit_ngn, reference,
          transaction_id, campaign_id, description)
       VALUES ($1,'vendor_available', $2,0,$3,$4,$5,'Campaign funding debit'),
              ($1,'campaign_expense', 0,$2,$3,$4,$5,'Campaign funding credit')`,
      [vendorId, amount, reference, tx.rows[0].id, campaignId]
    );
    await client.query(
      `UPDATE advertising_transactions
       SET status='verified', provider='velmora_wallet',
           provider_reference=$3, updated_at=NOW()
       WHERE campaign_id=$1 AND vendor_id=$2`,
      [campaignId, vendorId, reference]
    );
    await client.query(
      `UPDATE advertising_campaigns
       SET status='pending_approval', updated_at=NOW()
       WHERE id=$1 AND vendor_id=$2
         AND status IN ('draft','pending_payment','rejected')`,
      [campaignId, vendorId]
    );
    await logAudit(client, vendorId, vendorId, 'campaign_funded',
      reference, { campaignId, amount });
    return { campaignId, amount, balanceAfter: updated.rows[0].available_ngn };
  });
  if (result.error) {
    response.status(result.status).json({ error: result.error });
    return;
  }
  response.status(201).json(result);
}));

router.get('/transactions.csv', requireApprovedVendor, asyncRoute(async (request, response) => {
  const vendorId = getRequestActorId(request);
  const result = await pool.query(
    `SELECT created_at, type, direction, status, amount_ngn, reference, description
     FROM vendor_wallet_transactions WHERE vendor_id=$1
     ORDER BY created_at DESC`,
    [vendorId]
  );
  const escapeCsv = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  const lines = [
    'Created At,Type,Direction,Status,Amount NGN,Reference,Description',
    ...result.rows.map((row) => [
      row.created_at.toISOString(), row.type, row.direction, row.status,
      row.amount_ngn, row.reference, row.description
    ].map(escapeCsv).join(','))
  ];
  response.setHeader('Content-Type', 'text/csv; charset=utf-8');
  response.setHeader('Content-Disposition', 'attachment; filename="velmora-wallet-transactions.csv"');
  response.send(lines.join('\r\n'));
}));

export async function allocateVendorPendingEarnings(orderId) {
  return withTransaction(async (client) => {
    const items = await client.query(
      `SELECT oi.vendor_id, COALESCE(SUM(oi.line_total_ngn),0) AS gross
       FROM order_items oi
       JOIN orders o ON o.id=oi.order_id
       WHERE oi.order_id=$1 AND oi.vendor_id IS NOT NULL
       GROUP BY oi.vendor_id`,
      [orderId]
    );
    for (const item of items.rows) {
      const gross = safeMoney(item.gross);
      if (!gross) continue;
      const fee = gross * config.vendorPlatformFeeBps / 10000;
      const net = gross - fee;
      const reference = `SALE-PENDING-${orderId}-${item.vendor_id}`;
      const inserted = await client.query(
        `INSERT INTO vendor_wallet_transactions
           (vendor_id, type, direction, status, amount_ngn, order_id,
            reference, description, metadata)
         VALUES ($1,'sale_pending','credit','pending',$2,$3,$4,
                 'Eligible order earnings held pending settlement','{}'::jsonb)
         ON CONFLICT (reference) DO NOTHING
         RETURNING id`,
        [item.vendor_id, net, orderId, reference]
      );
      if (!inserted.rowCount) continue;
      await ensureVendorWallet(item.vendor_id);
      await client.query(
        `INSERT INTO vendor_pending_earnings
           (vendor_id, order_id, gross_ngn, fee_ngn, net_ngn, eligible_at)
         VALUES ($1,$2,$3,$4,$5,NOW() + ($6 || ' days')::interval)
         ON CONFLICT (order_id,vendor_id) DO NOTHING`,
        [item.vendor_id, orderId, gross, fee, net, config.vendorSettlementDays]
      );
      await client.query(
        `UPDATE vendor_wallet_accounts
         SET pending_ngn=pending_ngn+$2, total_earned_ngn=total_earned_ngn+$2, updated_at=NOW()
         WHERE vendor_id=$1`,
        [item.vendor_id, net]
      );
      await client.query(
        `INSERT INTO vendor_ledger_entries
           (vendor_id, account_code, debit_ngn, credit_ngn, reference,
            transaction_id, order_id, description)
         VALUES ($1,'vendor_pending',0,$2,$3,$4,$5,'Sale earnings pending'),
                ($1,'sales_clearing',$2,0,$3,$4,$5,'Sale earnings clearing')`,
        [item.vendor_id, net, reference, inserted.rows[0].id, orderId]
      );
    }
  });
}

export async function settleVendorPendingEarnings(orderId = null) {
  return withTransaction(async (client) => {
    const due = await client.query(
      `SELECT id, vendor_id, order_id, net_ngn
       FROM vendor_pending_earnings
       WHERE status='pending'
         AND eligible_at <= NOW()
         AND ($1::uuid IS NULL OR order_id=$1)
         AND EXISTS (
           SELECT 1 FROM orders o
           WHERE o.id=vendor_pending_earnings.order_id
             AND o.status='paid'
         )
         AND EXISTS (
           SELECT 1 FROM order_delivery_routes r
           WHERE r.order_id=vendor_pending_earnings.order_id
             AND r.status='delivered'
         )
       FOR UPDATE`,
      [orderId]
    );
    for (const earning of due.rows) {
      const reference = `SALE-SETTLED-${earning.order_id}-${earning.vendor_id}`;
      const tx = await client.query(
        `INSERT INTO vendor_wallet_transactions
           (vendor_id, type, direction, status, amount_ngn, order_id,
            reference, description, completed_at)
         VALUES ($1,'sale_settlement','credit','completed',$2,$3,$4,
                 'Pending earnings released to available balance',NOW())
         ON CONFLICT (reference) DO NOTHING
         RETURNING id`,
        [earning.vendor_id, earning.net_ngn, earning.order_id, reference]
      );
      if (!tx.rowCount) continue;
      await client.query(
        `UPDATE vendor_pending_earnings SET status='settled', settled_at=NOW() WHERE id=$1`,
        [earning.id]
      );
      await client.query(
        `UPDATE vendor_wallet_accounts
         SET pending_ngn=GREATEST(pending_ngn-$2,0),
             available_ngn=available_ngn+$2, updated_at=NOW()
         WHERE vendor_id=$1`,
        [earning.vendor_id, earning.net_ngn]
      );
      await client.query(
        `INSERT INTO vendor_ledger_entries
           (vendor_id, account_code, debit_ngn, credit_ngn, reference,
            transaction_id, order_id, description)
         VALUES ($1,'vendor_pending',$2,0,$3,$4,$5,'Pending earnings released'),
                ($1,'vendor_available',0,$2,$3,$4,$5,'Available earnings credited')`,
        [earning.vendor_id, earning.net_ngn, reference, tx.rows[0].id, earning.order_id]
      );
    }
    return due.rowCount;
  });
}

router.post('/settle-due', requireCsrf, requireAdmin, asyncRoute(async (request, response) => {
  const count = await settleVendorPendingEarnings();
  response.json({ settledEarnings: count });
}));

router.post('/disputes/:orderId', requireCsrf, requireAdmin, asyncRoute(async (request, response) => {
  const orderId = request.params.orderId;
  if (!uuidPattern.test(orderId)) {
    response.status(400).json({ error: 'Order ID is invalid.' });
    return;
  }
  const action = request.body?.action === 'release' ? 'release' : 'hold';
  const reason = typeof request.body?.reason === 'string'
    ? request.body.reason.trim().slice(0, 500)
    : 'Order dispute';
  const result = await withTransaction(async (client) => {
    const earnings = await client.query(
      `SELECT id, vendor_id, net_ngn, status
       FROM vendor_pending_earnings
       WHERE order_id=$1 AND status IN ('pending','settled','disputed')
       FOR UPDATE`,
      [orderId]
    );
    let affected = 0;
    for (const earning of earnings.rows) {
      const reference = `DISPUTE-${action === 'hold' ? 'HOLD' : 'RELEASE'}-${orderId}-${earning.vendor_id}`;
      if (action === 'hold') {
        if (earning.status === 'pending') {
          await client.query(
            `UPDATE vendor_pending_earnings SET status='disputed' WHERE id=$1`,
            [earning.id]
          );
        } else if (earning.status === 'settled') {
          await client.query(
            `UPDATE vendor_wallet_accounts
             SET available_ngn=GREATEST(available_ngn-$2,0),
                 pending_ngn=pending_ngn+$2, updated_at=NOW()
             WHERE vendor_id=$1`,
            [earning.vendor_id, earning.net_ngn]
          );
          await client.query(
            `UPDATE vendor_pending_earnings SET status='disputed' WHERE id=$1`,
            [earning.id]
          );
        } else {
          continue;
        }
      } else {
        if (earning.status !== 'disputed') continue;
        await client.query(
          `UPDATE vendor_pending_earnings SET status='settled' WHERE id=$1`,
          [earning.id]
        );
        await client.query(
          `UPDATE vendor_wallet_accounts
           SET pending_ngn=GREATEST(pending_ngn-$2,0),
               available_ngn=available_ngn+$2, updated_at=NOW()
           WHERE vendor_id=$1`,
          [earning.vendor_id, earning.net_ngn]
        );
      }
      await client.query(
        `INSERT INTO vendor_wallet_transactions
           (vendor_id, type, direction, status, amount_ngn, order_id,
            reference, description, completed_at)
         VALUES ($1,$2,'debit',$3,$4,$5,$6,$7,NOW())
         ON CONFLICT (reference) DO NOTHING`,
        [earning.vendor_id,
         action === 'hold' ? 'dispute_hold' : 'dispute_release',
         action === 'hold' ? 'disputed' : 'completed',
         earning.net_ngn, orderId, reference, reason]
      );
      await logAudit(client, earning.vendor_id, getRequestActorId(request),
        `dispute_${action}`, reference, { orderId, reason });
      affected++;
    }
    return affected;
  });
  response.json({ affectedEarnings: result, action });
});

router.post('/refunds/:orderId', requireCsrf, requireAdmin, asyncRoute(async (request, response) => {
  const orderId = request.params.orderId;
  if (!uuidPattern.test(orderId)) {
    response.status(400).json({ error: 'Order ID is invalid.' });
    return;
  }
  const reason = typeof request.body?.reason === 'string'
    ? request.body.reason.trim().slice(0, 500)
    : 'Refund processed';
  const result = await withTransaction(async (client) => {
    const pending = await client.query(
      `SELECT id, vendor_id, net_ngn, status
       FROM vendor_pending_earnings WHERE order_id=$1 AND status IN ('pending','settled')
       FOR UPDATE`,
      [orderId]
    );
    let reversed = 0;
    for (const earning of pending.rows) {
      const reference = `SALE-REFUND-${orderId}-${earning.vendor_id}`;
      const tx = await client.query(
        `INSERT INTO vendor_wallet_transactions
           (vendor_id, type, direction, status, amount_ngn, order_id,
            reference, description, completed_at)
         VALUES ($1,'sale_refund','debit','completed',$2,$3,$4,$5,NOW())
         ON CONFLICT (reference) DO NOTHING
         RETURNING id`,
        [earning.vendor_id, earning.net_ngn, orderId, reference, reason]
      );
      if (!tx.rowCount) continue;
      if (earning.status === 'pending') {
        await client.query(
          `UPDATE vendor_wallet_accounts
           SET pending_ngn=GREATEST(pending_ngn-$2,0),
               total_earned_ngn=GREATEST(total_earned_ngn-$2,0), updated_at=NOW()
           WHERE vendor_id=$1`,
          [earning.vendor_id, earning.net_ngn]
        );
      } else {
        await client.query(
          `UPDATE vendor_wallet_accounts
           SET available_ngn=GREATEST(available_ngn-$2,0),
               total_earned_ngn=GREATEST(total_earned_ngn-$2,0), updated_at=NOW()
           WHERE vendor_id=$1`,
          [earning.vendor_id, earning.net_ngn]
        );
      }
      await client.query(
        `UPDATE vendor_pending_earnings SET status='refunded' WHERE id=$1`,
        [earning.id]
      );
      reversed++;
    }
    return reversed;
  });
  response.json({ reversedEarnings: result });
});

export async function handlePaystackWebhook(request, response) {
  if (!config.paystackSecretKey) {
    response.status(503).json({ error: 'Paystack webhook is not configured.' });
    return;
  }
  const signature = request.get('x-paystack-signature') || '';
  const rawBody = Buffer.isBuffer(request.body)
    ? request.body
    : Buffer.from(JSON.stringify(request.body || {}));
  const expected = crypto.createHmac('sha512', config.paystackSecretKey)
    .update(rawBody)
    .digest('hex');
  const signatureBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (!signature
    || signatureBuffer.length !== expectedBuffer.length
    || !crypto.timingSafeEqual(signatureBuffer, expectedBuffer)) {
    response.status(401).json({ error: 'Invalid webhook signature.' });
    return;
  }
  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    response.status(400).json({ error: 'Invalid webhook payload.' });
    return;
  }
  if (payload.event === 'charge.success' && payload.data?.status === 'success') {
    const reference = typeof payload.data.reference === 'string'
      ? payload.data.reference
      : '';
    if (reference) {
      const order = await pool.query(
        `UPDATE orders SET status='paid', payment_provider='paystack',
           payment_reference=$2, updated_at=NOW()
         WHERE payment_reference=$2 AND status='pending_payment'
         RETURNING id`,
        [reference, reference]
      );
      for (const row of order.rows) await allocateVendorPendingEarnings(row.id);
    }
  }
  if (payload.event === 'transfer.success' || payload.event === 'transfer.failed') {
    const reference = payload.data?.reference;
    if (reference) {
      await pool.query(
        `UPDATE vendor_withdrawals
         SET status=$2, completed_at=CASE WHEN $2='completed' THEN NOW() ELSE completed_at END,
             failure_reason=$3
         WHERE paystack_reference=$1`,
        [reference,
         payload.event === 'transfer.success' ? 'completed' : 'failed',
         payload.event === 'transfer.failed'
           ? String(payload.data?.reason || payload.data?.failure_reason || 'Transfer failed').slice(0, 500)
           : null]
      );
      if (payload.event === 'transfer.failed') {
        await pool.query(
          `UPDATE vendor_wallet_accounts w
           SET available_ngn=w.available_ngn+v.amount_ngn,
               withdrawn_ngn=GREATEST(w.withdrawn_ngn-v.amount_ngn,0), updated_at=NOW()
           FROM vendor_withdrawals v
           WHERE v.paystack_reference=$1 AND v.vendor_id=w.vendor_id`,
          [reference]
        );
        const failed = await pool.query(
          `SELECT vendor_id, amount_ngn, id
           FROM vendor_withdrawals WHERE paystack_reference=$1`,
          [reference]
        );
        if (failed.rowCount) {
          await pool.query(
            `INSERT INTO vendor_wallet_transactions
               (vendor_id, type, direction, status, amount_ngn, withdrawal_id,
                reference, description, completed_at)
             VALUES ($1,'withdrawal_failed','credit','completed',$2,$3,$4,
                     'Failed withdrawal reversed',NOW())
             ON CONFLICT (reference) DO NOTHING`,
            [failed.rows[0].vendor_id, failed.rows[0].amount_ngn,
             failed.rows[0].id, `WDL-FAILED-${reference}`]
          );
        }
      }
    }
  }
  response.status(200).json({ received: true });
}
