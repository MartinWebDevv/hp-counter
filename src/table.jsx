import React from 'react';
import { createRoot } from 'react-dom/client';
import TableDisplay from './components/TableDisplay';

createRoot(document.getElementById('root')).render(<TableDisplay token={location.hash.slice(1)} />);
