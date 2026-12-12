import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './map-setup';
import './styles.css';
import './theme.css';
import './layout.css';
import './overview.css';
import './tables.css';
import { applySavedTheme } from './theme';
import { App } from './App';

applySavedTheme();

createRoot(document.getElementById('root')!).render(<App />);
