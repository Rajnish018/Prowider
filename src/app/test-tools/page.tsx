import { ProtectedPage } from '../../components/ProtectedPage';
import { TestToolsPage } from '../../components/TestToolsPage';

export default function TestToolsRoute() { return <ProtectedPage><TestToolsPage /></ProtectedPage>; }
