import React, { type ReactNode } from 'react';
import '@abgov/web-components';
import {
  GoabAppFooter, GoabAppHeader, GoabBadge, GoabPageBlock, GoabWorkspaceLayout,
} from '@abgov/react-components';
import './theme.css';

export const prototypeNotice = 'Prototype for a hackathon. Simulated data. Not a Government of Alberta service.';

export function PrototypeBanner() {
  return <p className="lantern-notice">{prototypeNotice}</p>;
}

export interface ShellProps {
  children: ReactNode;
  serviceName?: string;
  homeUrl?: string;
  languageSwitch?: ReactNode;
  feedbackUrl?: string;
}

function Header({ serviceName = 'Lantern', homeUrl = '/', languageSwitch, feedbackUrl = '#lantern-feedback' }: Omit<ShellProps, 'children'>) {
  return <header>
    <a className="lantern-skip" href="#lantern-main">Skip to main content</a>
    <PrototypeBanner />
    <GoabAppHeader heading={serviceName} url={homeUrl}
      phase={<GoabBadge type="information" content="Alpha" />}
      utilities={<div className="lantern-tools">{languageSwitch}<a href={feedbackUrl}>Give feedback</a></div>}
      maxContentWidth="75rem" />
  </header>;
}

function Feedback() {
  return <aside id="lantern-feedback" className="lantern-feedback" aria-label="Prototype feedback" tabIndex={-1}>
    <strong>Help improve this demo</strong>
    <p>Tell the hackathon team what was hard to use. Please do not share personal or medical details.</p>
  </aside>;
}

export function PublicFormShell({ children, ...header }: ShellProps) {
  return <div className="lantern-public">
    <Header {...header} />
    <GoabPageBlock width="48rem">
      <main id="lantern-main" className="lantern-content" tabIndex={-1}>{children}</main>
      {!header.feedbackUrl && <Feedback />}
    </GoabPageBlock>
    <footer><GoabAppFooter maxContentWidth="75rem" /></footer>
  </div>;
}

export function WorkspaceShell({ sideMenu, children, ...header }: ShellProps & { sideMenu?: ReactNode }) {
  return <GoabWorkspaceLayout sideMenu={sideMenu} pageHeader={<Header {...header} />}>
    <main id="lantern-main" className="lantern-work" tabIndex={-1}>{children}</main>
    {!header.feedbackUrl && <Feedback />}
  </GoabWorkspaceLayout>;
}
