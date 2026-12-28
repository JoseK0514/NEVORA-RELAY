import { useEffect } from 'react';
import { TESTING_TOOLS } from '../../tools.ts';
import { useOwner } from '../kit.tsx';
import { navigate, type OwnerRoute, useQuery } from '../router.tsx';
import { AccountScreen, accountRoutes } from './account.tsx';
import { ChecklistScreen } from './checklist.tsx';
import { ReportScreen } from './days.tsx';
import { KitchenScreen, OverviewScreen } from './now.tsx';
import { OrderDetailScreen, OrdersScreen, PortionScreen } from './orders.tsx';
import { SupportScreen, TeamScreen } from './people.tsx';
import { PosScreen } from './pos.tsx';
import { AuditScreen, ExportScreen, ProblemsScreen, RecoveryScreen } from './records.tsx';
import { LocationScreen, MoreScreen, PinScreen, RestaurantScreen, SetupScreen } from './setup.tsx';
import { SimulatedPosScreen } from './simpos.tsx';
import { type TodayList, TodayListScreen, TodayScreen } from './today.tsx';
import './day.css';

const lists: TodayList[] = ['old', 'completed', 'times', 'late', 'remakes'];

/** The owner's day, the live kitchen, and what is set up once: people, screens, POS and records. */
export const dayRoutes: OwnerRoute[] = [
  { path: '/today', render: () => <TodayScreen /> },
  { path: '/today/report', render: () => <ReportScreen /> },
  ...lists.map((kind) => ({ path: `/today/${kind}`, render: () => <TodayListScreen kind={kind} /> })),
  { path: '/orders', render: () => <OrdersScreen /> },
  { path: '/orders/:id', render: ({ id = '' }) => <OrderDetailScreen id={id} /> },
  { path: '/orders/:id/portions/:attempt', render: ({ id = '', attempt = '' }) => <PortionScreen orderId={id} attemptId={attempt} /> },
  { path: '/overview', render: () => <OverviewScreen /> },
  { path: '/kitchen', render: () => <KitchenScreen /> },
  { path: '/setup', render: () => <SetupScreen /> },
  { path: '/setup/more', render: () => <MoreScreen /> },
  { path: '/setup/checklist', render: () => <ChecklistScreen /> },
  { path: '/setup/location', render: () => <LocationScreen /> },
  { path: '/setup/team', render: () => <TeamScreen /> },
  { path: '/setup/support', render: () => <SupportScreen /> },
  { path: '/setup/account', render: () => <AccountScreen /> },
  { path: '/setup/pin', render: () => <PinScreen /> },
  ...accountRoutes,
  { path: '/setup/pos', render: () => <PosScreen /> },
  { path: '/setup/restaurant', render: () => <RestaurantScreen /> },
  { path: '/setup/problems', render: () => <ProblemsScreen /> },
  { path: '/setup/audit', render: () => <AuditScreen /> },
  { path: '/setup/export', render: () => <ExportScreen /> },
  { path: '/setup/recovery', render: () => <RecoveryScreen /> },
  ...(TESTING_TOOLS ? [{ path: '/setup/simulated-pos', render: () => <SimulatedPosScreen /> }] : []),
];

type Way = (query: URLSearchParams, can: (permission: string) => boolean) => string;

/** Sends an address on to where its screen is now. */
function SentOn({ way }: { way: Way }) {
  const owner = useOwner();
  const [query] = useQuery();
  const to = way(query, owner.can);
  useEffect(() => navigate(to, { replace: true }), [to]);
  return null;
}

/** Addresses from before, which people have kept and which older messages name. They come last, so a screen of its own wins. */
export const oldAddresses: OwnerRoute[] = (
  [
    ['/setup/devices', () => '/setup/team'],
    ['/days', (query) => (query.get('day') ? `/today?day=${encodeURIComponent(query.get('day') ?? '')}` : '/today')],
    ['/today/low', (_, can) => (can('inventory.view') ? '/inventory?show=attention' : '/today')],
    ['/today/waste', () => '/today/remakes'],
    ['/menu', (query) => (query.get('show') === 'without-recipe' ? '/setup/recipes' : '/setup/categories')],
  ] satisfies [string, Way][]
).map(([path, way]) => ({ path, render: () => <SentOn way={way} /> }));
