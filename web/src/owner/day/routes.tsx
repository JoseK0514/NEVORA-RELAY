import { TESTING_TOOLS } from '../../tools.ts';
import type { OwnerRoute } from '../router.tsx';
import { DaysScreen } from './days.tsx';
import { KitchenScreen, OverviewScreen } from './now.tsx';
import { OrderDetailScreen, OrdersScreen, PortionScreen } from './orders.tsx';
import { DevicesScreen, TeamScreen } from './people.tsx';
import { PosScreen } from './pos.tsx';
import { AuditScreen, ExportScreen, ProblemsScreen, RecoveryScreen } from './records.tsx';
import { LocationScreen, PasswordScreen, PinScreen, RecoveryCodeScreen, RestaurantScreen, SetupScreen } from './setup.tsx';
import { SimulatedPosScreen } from './simpos.tsx';
import { type TodayList, TodayListScreen, TodayScreen } from './today.tsx';
import './day.css';

const lists: TodayList[] = ['old', 'completed', 'times', 'late', 'remakes', 'low', 'waste'];

/** The owner's day, the live kitchen, and what is set up once: people, devices, POS and records. */
export const dayRoutes: OwnerRoute[] = [
  { path: '/today', render: () => <TodayScreen /> },
  ...lists.map((kind) => ({ path: `/today/${kind}`, render: () => <TodayListScreen kind={kind} /> })),
  { path: '/orders', render: () => <OrdersScreen /> },
  { path: '/orders/:id', render: ({ id = '' }) => <OrderDetailScreen id={id} /> },
  { path: '/orders/:id/portions/:attempt', render: ({ id = '', attempt = '' }) => <PortionScreen orderId={id} attemptId={attempt} /> },
  { path: '/overview', render: () => <OverviewScreen /> },
  { path: '/days', render: () => <DaysScreen /> },
  { path: '/kitchen', render: () => <KitchenScreen /> },
  { path: '/setup', render: () => <SetupScreen /> },
  { path: '/setup/location', render: () => <LocationScreen /> },
  { path: '/setup/team', render: () => <TeamScreen /> },
  { path: '/setup/devices', render: () => <DevicesScreen /> },
  { path: '/setup/pin', render: () => <PinScreen /> },
  { path: '/setup/password', render: () => <PasswordScreen /> },
  { path: '/setup/recovery-code', render: () => <RecoveryCodeScreen /> },
  { path: '/setup/pos', render: () => <PosScreen /> },
  { path: '/setup/restaurant', render: () => <RestaurantScreen /> },
  { path: '/setup/problems', render: () => <ProblemsScreen /> },
  { path: '/setup/audit', render: () => <AuditScreen /> },
  { path: '/setup/export', render: () => <ExportScreen /> },
  { path: '/setup/recovery', render: () => <RecoveryScreen /> },
  ...(TESTING_TOOLS ? [{ path: '/setup/simulated-pos', render: () => <SimulatedPosScreen /> }] : []),
];
