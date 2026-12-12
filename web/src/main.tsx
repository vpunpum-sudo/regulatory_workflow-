import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './map-setup';
import '@fontsource/ibm-plex-sans-thai/thai-400.css';
import '@fontsource/ibm-plex-sans-thai/thai-500.css';
import '@fontsource/ibm-plex-sans-thai/thai-600.css';
import '@fontsource/ibm-plex-sans-thai/latin-400.css';
import '@fontsource/ibm-plex-sans-thai/latin-500.css';
import '@fontsource/ibm-plex-sans-thai/latin-600.css';
import './styles.css';
import './theme.css';
import { applySavedTheme } from './theme';
import { App } from './App';

applySavedTheme();

createRoot(document.getElementById('root')!).render(<App />);
