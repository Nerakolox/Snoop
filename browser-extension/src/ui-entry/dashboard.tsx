import './theme';
import Welcome from '../ui/Welcome';
import { createRoot } from 'react-dom/client';
import Dashboard from '../ui/Dashboard';

createRoot(document.getElementById('root')!).render(<Welcome popup={false}><Dashboard /></Welcome>);
