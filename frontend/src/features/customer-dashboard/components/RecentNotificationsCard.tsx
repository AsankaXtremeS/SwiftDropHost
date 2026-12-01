import { ArrowRight, Bell, CircleCheck, CircleX, Info, Truck, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { PATHS } from '../../../routes/paths';
import { cn } from '../../../utils/cn';
import { notificationsApi } from '../../notifications/api';
import type { NotificationItem } from '../../notifications/types';
import { formatRelative } from '../../shared-parcels/parcelDisplay';
import { useApiData } from '../../shared-parcels/useApiData';

/** How many of the newest notifications the dashboard shows. */
const SHOWN = 5;

type Kind = 'transit' | 'delivered' | 'failed' | 'info';

const KIND: Record<Kind, { icon: LucideIcon; tile: string; dot: string }> = {
  transit: { icon: Truck, tile: 'bg-blue-50 text-blue-600', dot: 'bg-blue-500' },
  delivered: { icon: CircleCheck, tile: 'bg-brand-50 text-brand-600', dot: 'bg-brand-600' },
  failed: { icon: CircleX, tile: 'bg-red-50 text-red-600', dot: 'bg-red-500' },
  info: { icon: Info, tile: 'bg-slate-100 text-slate-500', dot: 'bg-slate-400' },
};

/** Picks the icon from the notification text (the API has no status field). */
function kindOf(item: NotificationItem): Kind {
  const text = `${item.title} ${item.message}`.toLowerCase();
  if (text.includes('fail')) return 'failed';
  if (text.includes('delivered')) return 'delivered';
  if (text.includes('transit') || text.includes('out for delivery') || text.includes('picked up')) {
    return 'transit';
  }
  return 'info';
}

/** "Recent Notifications" panel of the customer dashboard (notification module, Member 10). */
export default function RecentNotificationsCard() {
  const notifications = useApiData('dashboard-notifications', () =>
    notificationsApi.getNotifications(),
  );
  // Fixed when the card first renders, so the "x ago" labels stay stable between renders.
  const [now] = useState(() => Date.now());
  const items =
    notifications.status === 'success'
      ? [...notifications.data]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, SHOWN)
      : [];

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-lg font-semibold text-slate-900">Recent Notifications</h2>
        <Link
          to={PATHS.customerNotifications}
          className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:text-brand-800"
        >
          View all
          <ArrowRight className="size-4" aria-hidden="true" />
        </Link>
      </div>

      {notifications.status === 'loading' && (
        <div className="space-y-3 py-2" aria-busy="true" aria-label="Loading notifications">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="h-14 animate-pulse rounded-lg bg-slate-100" />
          ))}
        </div>
      )}

      {notifications.status === 'error' && (
        <p className="py-6 text-center text-sm text-slate-500">
          Could not load notifications.{' '}
          <button
            type="button"
            className="font-semibold text-brand-700 underline"
            onClick={notifications.retry}
          >
            Try again
          </button>
        </p>
      )}

      {notifications.status === 'success' && items.length === 0 && (
        <div className="flex flex-col items-center py-8 text-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-slate-100 text-slate-400">
            <Bell className="size-6" aria-hidden="true" />
          </span>
          <p className="mt-3 text-sm font-medium text-slate-700">No notifications yet</p>
          <p className="mt-1 text-xs text-slate-500">
            We'll let you know here as your parcels move.
          </p>
        </div>
      )}

      {items.length > 0 && (
        <ol>
          {items.map((item) => {
            const kind = KIND[kindOf(item)];
            const Icon = kind.icon;
            return (
              <li
                key={item.id}
                className="relative flex gap-3 border-b border-slate-100 py-4 pl-4 last:border-b-0"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'absolute top-6 left-0 size-1.5 rounded-full',
                    item.isRead ? 'bg-slate-200' : kind.dot,
                  )}
                />
                <span
                  className={cn(
                    'flex size-9 shrink-0 items-center justify-center rounded-full',
                    kind.tile,
                  )}
                >
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <p
                      className={cn(
                        'text-sm text-slate-900',
                        item.isRead ? 'font-medium' : 'font-semibold',
                      )}
                    >
                      {item.title}
                      {!item.isRead && <span className="sr-only"> (unread)</span>}
                    </p>
                    <p className="shrink-0 text-xs text-slate-500">
                      {formatRelative(item.createdAt, now)}
                    </p>
                  </div>
                  <p className="mt-1 text-sm text-slate-500">{item.message}</p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
