import './theme';
import Welcome from '../ui/Welcome';
import { createRoot } from 'react-dom/client';
import Popup from '../ui/Popup';

createRoot(document.getElementById('root')!).render(<Welcome popup={true}><Popup /></Welcome>);
