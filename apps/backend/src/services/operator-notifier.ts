/**
 * Operator notification outbox worker.
 * Runs every 10 seconds, picks PENDING notifications, delivers them.
 *
 * Phase 10.5: durable browser push via VAPID (web-push).
 * In-app WebSocket events are published immediately by the command that creates
 * the notification, so replaying them here would notify connected operators twice.
 * Email (Resend) and Telegram hooks can be wired in later.
 */

import { prisma } from '../db/prisma.js';
import type { WorkerHandle } from '../contracts/infrastructure.js';

let interval: ReturnType<typeof setInterval> | null = null;
let owners = 0;

export async function startOperatorNotifier(): Promise<WorkerHandle> {
  interval ??= setInterval(() => void processNotifications(), 10_000);
  owners++;

  // Keep one outbox poller per process while any worker still owns it.
  let stopped = false;
  return {
    async stop() {
      if (stopped) return;
      stopped = true;
      owners--;
      if (owners === 0 && interval !== null) {
        clearInterval(interval);
        interval = null;
      }
    },
  };
}

export async function processNotifications(): Promise<void> {
  // Pick up to 20 PENDING notifications older than 1 second
  const pending = await prisma.operatorNotification.findMany({
    where: {
      status: 'PENDING',
      createdAt: { lte: new Date(Date.now() - 1000) },
    },
    take: 20,
    orderBy: { createdAt: 'asc' },
  });

  for (const notif of pending) {
    try {
      // Web Push delivery (if push subscriptions exist for the target user).
      // The realtime event was already published at the point of creation.
      if (notif.channels.includes('browser')) {
        await deliverBrowserPush(notif);
      }

      await prisma.operatorNotification.update({
        where: { id: notif.id },
        data: { status: 'DELIVERED', deliveredAt: new Date() },
      });
    } catch (err) {
      const newAttempts = notif.attempts + 1;
      await prisma.operatorNotification.update({
        where: { id: notif.id },
        data: {
          attempts: newAttempts,
          status: newAttempts >= 3 ? 'FAILED' : 'PENDING',
        },
      });
    }
  }
}

async function deliverBrowserPush(
  notif: Awaited<ReturnType<typeof prisma.operatorNotification.findMany>>[0],
): Promise<void> {
  // Find push subscriptions for target users
  let subscriptions: Awaited<ReturnType<typeof prisma.pushSubscription.findMany>>;

  if (notif.userId) {
    // Targeted delivery to a specific user
    subscriptions = await prisma.pushSubscription.findMany({
      where: { userId: notif.userId },
    });
  } else {
    // Broadcast: deliver to all operators in the tenant
    const tenantUsers = await prisma.user.findMany({
      where: { tenantId: notif.tenantId },
      select: { id: true },
    });
    subscriptions = await prisma.pushSubscription.findMany({
      where: { userId: { in: tenantUsers.map((u) => u.id) } },
    });
  }

  if (subscriptions.length === 0) return;

  // web-push is an optional dependency — import dynamically
  interface WebPushLib {
    setVapidDetails: (subject: string, publicKey: string, privateKey: string) => void;
    sendNotification: (
      subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
      payload: string,
    ) => Promise<unknown>;
  }
  let webpush: WebPushLib | undefined;
  try {
    webpush = (await import('web-push')) as unknown as WebPushLib;
  } catch {
    // web-push not installed — skip browser push
    return;
  }

  const vapidPublic = process.env['VAPID_PUBLIC_KEY'];
  const vapidPrivate = process.env['VAPID_PRIVATE_KEY'];
  const vapidSubject = process.env['VAPID_SUBJECT'] ?? 'mailto:admin@example.com';

  if (!vapidPublic || !vapidPrivate) return;

  webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);

  const payload = JSON.stringify({
    title: notif.type === 'HANDOFF_REQUESTED' ? 'New handoff request' : 'Notification',
    body: (notif.payload as Record<string, unknown>)['snippet'] ?? '',
    data: notif.payload,
  });

  if (!webpush) return;

  await Promise.allSettled(
    subscriptions.map((sub) =>
      webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload,
      ),
    ),
  );
}
