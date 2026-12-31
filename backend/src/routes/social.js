import { Router } from 'express';
import { asyncRoute } from '../async-route.js';
import { pool, withTransaction } from '../db.js';
import { getRequestActorId, requireCsrf, requireUser } from '../middleware.js';

const router = Router();
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const messageIdPattern = /^[1-9]\d{0,17}$/;

function parseMessage(value) {
  if (typeof value !== 'string') return null;
  const body = value.trim();
  return body.length > 0 && body.length <= 4000 ? body : null;
}

router.get('/inbox', requireUser, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const result = await pool.query(
    `SELECT c.id, c.created_at AS "createdAt", c.updated_at AS "updatedAt",
            CASE WHEN c.customer_id = $1 THEN vendor.id ELSE customer.id END AS "otherUserId",
            CASE WHEN c.customer_id = $1 THEN vendor.display_name ELSE customer.display_name END AS "otherUserName",
            CASE WHEN c.customer_id = $1 THEN vp.business_name ELSE NULL END AS "storeName",
            latest.body AS "lastMessage", latest.created_at AS "lastMessageAt",
            (SELECT COUNT(*)::INTEGER FROM vendor_messages unread
             WHERE unread.conversation_id = c.id AND unread.sender_id <> $1
               AND unread.read_at IS NULL) AS "unreadCount"
     FROM vendor_conversations c
     JOIN users customer ON customer.id = c.customer_id
     JOIN users vendor ON vendor.id = c.vendor_id
     LEFT JOIN vendor_profiles vp ON vp.user_id = c.vendor_id
     LEFT JOIN LATERAL (
       SELECT m.body, m.created_at FROM vendor_messages m
       WHERE m.conversation_id = c.id
       ORDER BY m.created_at DESC, m.id DESC LIMIT 1
     ) latest ON TRUE
     WHERE c.customer_id = $1 OR c.vendor_id = $1
     ORDER BY COALESCE(latest.created_at, c.updated_at) DESC, c.id`,
    [actorId]
  );
  response.json({ conversations: result.rows });
}));

router.post('/conversations', requireCsrf, requireUser, asyncRoute(async (request, response) => {
  const customerId = getRequestActorId(request);
  const vendorId = request.body.vendorId;
  const body = parseMessage(request.body.body);
  if (!uuidPattern.test(String(vendorId || '')) || !body) {
    response.status(400).json({ error: 'Choose a vendor and enter a message of up to 4000 characters.' });
    return;
  }
  if (vendorId === customerId) {
    response.status(400).json({ error: 'You cannot message your own vendor account.' });
    return;
  }
  const vendor = await pool.query(
    `SELECT 1 FROM vendor_profiles WHERE user_id = $1 AND status = 'approved'`,
    [vendorId]
  );
  if (!vendor.rowCount) {
    response.status(404).json({ error: 'Approved vendor was not found.' });
    return;
  }
  const result = await withTransaction(async (client) => {
    const conversation = await client.query(
      `INSERT INTO vendor_conversations (customer_id, vendor_id)
       VALUES ($1, $2)
       ON CONFLICT (customer_id, vendor_id)
       DO UPDATE SET updated_at = vendor_conversations.updated_at
       RETURNING id`,
      [customerId, vendorId]
    );
    const conversationId = conversation.rows[0].id;
    const message = await client.query(
      `INSERT INTO vendor_messages (conversation_id, sender_id, body)
       VALUES ($1, $2, $3)
       RETURNING id, body, created_at AS "createdAt"`,
      [conversationId, customerId, body]
    );
    await client.query(
      `UPDATE vendor_conversations SET updated_at = NOW() WHERE id = $1`,
      [conversationId]
    );
    await client.query(
      `INSERT INTO vendor_notifications (recipient_id, actor_id, event_type, entity_id)
       VALUES ($1, $2, 'message', $3)`,
      [vendorId, customerId, conversationId]
    );
    return { conversationId, message: message.rows[0] };
  });
  response.status(201).json(result);
}));

router.get('/conversations/:conversationId', requireUser, asyncRoute(async (request, response) => {
  const conversationId = request.params.conversationId;
  const actorId = getRequestActorId(request);
  if (!uuidPattern.test(conversationId)) {
    response.status(400).json({ error: 'Conversation ID is invalid.' });
    return;
  }
  const conversation = await pool.query(
    `SELECT c.id, c.customer_id AS "customerId", c.vendor_id AS "vendorId",
            customer.display_name AS "customerName",
            vendor.display_name AS "vendorName", vp.business_name AS "storeName"
     FROM vendor_conversations c
     JOIN users customer ON customer.id = c.customer_id
     JOIN users vendor ON vendor.id = c.vendor_id
     LEFT JOIN vendor_profiles vp ON vp.user_id = c.vendor_id
     WHERE c.id = $1 AND (c.customer_id = $2 OR c.vendor_id = $2)`,
    [conversationId, actorId]
  );
  if (!conversation.rowCount) {
    response.status(404).json({ error: 'Conversation was not found.' });
    return;
  }
  await pool.query(
    `UPDATE vendor_messages SET read_at = NOW()
     WHERE conversation_id = $1 AND sender_id <> $2 AND read_at IS NULL`,
    [conversationId, actorId]
  );
  await pool.query(
    `UPDATE vendor_notifications SET read_at = COALESCE(read_at, NOW())
     WHERE recipient_id = $1 AND event_type = 'message' AND entity_id = $2`,
    [actorId, conversationId]
  );
  const messages = await pool.query(
    `SELECT m.id, m.sender_id AS "senderId", u.display_name AS "senderName",
            m.body, m.created_at AS "createdAt", m.read_at AS "readAt"
     FROM (
       SELECT id, sender_id, body, created_at, read_at
       FROM vendor_messages
       WHERE conversation_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT 500
     ) m
     JOIN users u ON u.id = m.sender_id
     ORDER BY m.created_at, m.id`,
    [conversationId]
  );
  response.json({ conversation: conversation.rows[0], messages: messages.rows });
}));

router.post('/conversations/:conversationId/messages', requireCsrf, requireUser, asyncRoute(async (request, response) => {
  const conversationId = request.params.conversationId;
  const actorId = getRequestActorId(request);
  const body = parseMessage(request.body.body);
  if (!uuidPattern.test(conversationId) || !body) {
    response.status(400).json({ error: 'Enter a message of up to 4000 characters.' });
    return;
  }
  const result = await withTransaction(async (client) => {
    const conversation = await client.query(
      `SELECT customer_id, vendor_id FROM vendor_conversations
       WHERE id = $1 AND (customer_id = $2 OR vendor_id = $2)
       FOR UPDATE`,
      [conversationId, actorId]
    );
    if (!conversation.rowCount) return null;
    const message = await client.query(
      `INSERT INTO vendor_messages (conversation_id, sender_id, body)
       VALUES ($1, $2, $3)
       RETURNING id, body, created_at AS "createdAt"`,
      [conversationId, actorId, body]
    );
    await client.query(
      `UPDATE vendor_conversations SET updated_at = NOW() WHERE id = $1`,
      [conversationId]
    );
    const recipientId = conversation.rows[0].customer_id === actorId
      ? conversation.rows[0].vendor_id
      : conversation.rows[0].customer_id;
    await client.query(
      `INSERT INTO vendor_notifications (recipient_id, actor_id, event_type, entity_id)
       VALUES ($1, $2, 'message', $3)`,
      [recipientId, actorId, conversationId]
    );
    return { ...message.rows[0], senderId: actorId };
  });
  if (!result) {
    response.status(404).json({ error: 'Conversation was not found.' });
    return;
  }
  response.status(201).json({ message: result });
}));

router.get('/notifications', requireUser, asyncRoute(async (request, response) => {
  const actorId = getRequestActorId(request);
  const result = await pool.query(
    `SELECT n.id, n.event_type AS "eventType", n.entity_id AS "entityId",
            n.created_at AS "createdAt", n.read_at AS "readAt",
            u.display_name AS "actorName",
            CASE
              WHEN n.event_type = 'follow' THEN n.entity_id
              WHEN n.event_type IN ('reel_like', 'reel_comment') THEN
                (SELECT r.vendor_id FROM reels r WHERE r.id = n.entity_id)
              WHEN n.event_type IN ('photo_like', 'photo_comment') THEN
                (SELECT p.vendor_id FROM vendor_photo_posts p WHERE p.id = n.entity_id)
              ELSE NULL
            END AS "vendorId"
     FROM vendor_notifications n
     LEFT JOIN users u ON u.id = n.actor_id
     WHERE n.recipient_id = $1
     ORDER BY n.created_at DESC, n.id DESC
     LIMIT 100`,
    [actorId]
  );
  response.json({ notifications: result.rows });
}));

router.patch('/notifications/:notificationId/read', requireCsrf, requireUser, asyncRoute(async (request, response) => {
  const notificationId = request.params.notificationId;
  if (!messageIdPattern.test(notificationId)) {
    response.status(400).json({ error: 'Notification ID is invalid.' });
    return;
  }
  const result = await pool.query(
    `UPDATE vendor_notifications SET read_at = COALESCE(read_at, NOW())
     WHERE id = $1 AND recipient_id = $2`,
    [notificationId, getRequestActorId(request)]
  );
  if (!result.rowCount) {
    response.status(404).json({ error: 'Notification was not found.' });
    return;
  }
  response.status(204).end();
}));

router.patch('/notifications/read-all', requireCsrf, requireUser, asyncRoute(async (request, response) => {
  await pool.query(
    `UPDATE vendor_notifications SET read_at = NOW()
     WHERE recipient_id = $1 AND read_at IS NULL`,
    [getRequestActorId(request)]
  );
  response.status(204).end();
}));

export default router;
