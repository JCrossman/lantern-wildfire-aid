import React from 'react';
import { createRoot } from 'react-dom/client';
import { GoabWorkSideMenu, GoabWorkSideMenuItem } from '@abgov/react-components';
import { PublicFormShell, WorkspaceShell } from '../index';

const desk = new URLSearchParams(location.search).has('desk');
const page = desk
  ? <WorkspaceShell serviceName="Lantern reception" sideMenu={
      <GoabWorkSideMenu heading="Reception" url="?desk" primaryContent={<GoabWorkSideMenuItem label="Check a pass" url="?desk" current />} />
    }>
      <h1>Check a pass</h1>
      <p>At a reception desk, a worker scans the pass or enters its short code. They see only the information needed at this desk.</p>
      <a href="?">See the public example</a>
    </WorkspaceShell>
  : <PublicFormShell serviceName="Lantern Pass">
      <h1>Your pass</h1>
      <p>Use one pass at a reception desk or a participating store. If you do not have a phone, a worker can print a pass for you.</p>
      <h2>At the grocery store</h2>
      <p>In this example, $200 is available for groceries. Show the code at the till. Enter your PIN yourself.</p>
      <a href="?desk">See the reception desk example</a>
    </PublicFormShell>;
const root = document.getElementById('root');
if (!root) throw new Error('Demo mount point is missing.');
createRoot(root).render(page);
