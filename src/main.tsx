import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import './styles/app.css';
import './styles/studio.css';
import './styles/storyboard.css';
import './styles/progress-bands.css';
import './styles/board-polish.css';
import './styles/writing-controls.css';
import './styles/find.css';
import './styles/motion.css';

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  );
}
