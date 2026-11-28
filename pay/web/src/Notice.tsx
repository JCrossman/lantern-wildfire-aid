import { useId, type ReactNode } from "react";

type Props = {
  type: "success" | "important" | "information";
  heading: string;
  children: ReactNode;
  ariaLive?: "assertive" | "polite";
  testId?: string;
};

export function Notice({ type, heading, children, ariaLive, testId }: Props) {
  const title = useId();
  return (
    <section className={`lp-notice lp-notice--${type}`} aria-labelledby={title} aria-live={ariaLive} data-testid={testId}>
      <p className="lp-notice__title" id={title}><strong>{heading}</strong></p>
      <div className="lp-notice__body">{children}</div>
    </section>
  );
}
