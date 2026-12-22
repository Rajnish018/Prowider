import { ProtectedPage } from '../../components/ProtectedPage';
import { DashboardPage } from '../../components/DashboardPage';

export default function DashboardRoute() { return <ProtectedPage><DashboardPage /></ProtectedPage>; }
