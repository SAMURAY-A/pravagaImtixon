import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { seedBundledDatasetIfEmpty } from './services/datasetService';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element not found');
}
async function startApp() {
  try {
    await seedBundledDatasetIfEmpty();
  } catch (error) {
    console.error('Unable to load the bundled question dataset:', error);
  }

  ReactDOM.createRoot(rootElement!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void startApp();
