import React from 'react';
import ReactDOM from 'react-dom/client';
import { ScreenNotice } from './components/remoteScreen/ScreenNotice';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ScreenNotice />
  </React.StrictMode>,
);
